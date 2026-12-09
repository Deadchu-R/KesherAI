import assert from "node:assert/strict";
import { test } from "node:test";
import { blockingChats, InstallWhenFree, type FreeState } from "./install-when-free.js";
import { DRAIN_NOTIFY_MS, UpdateDrain } from "./update-drain.js";
import { startsAgent, type Routine } from "./routines.js";
import { waitFor } from "./test-util.js";

const free: FreeState = { chats: 0, selfWork: false, downloads: 0, updating: false };

test("only working chats block; chats that only wait for the user never do, however recent", () => {
  const now = 100 * 3_600_000;
  const ids = blockingChats({ a: { status: "waiting", since: now - 1 }, b: { status: "waiting", since: now - 1000 }, c: { status: "running", since: now - 20 * 3_600_000 }, d: { status: "waiting", since: 0 } });
  assert.deepEqual(ids, ["c"]);
});

test("the drain starts and ends, tells the phone once after 90 minutes, and its code works once", () => {
  let t = 0;
  const d = new UpdateDrain(() => t);
  assert.equal(d.pending, false);
  d.begin();
  t = 1000;
  d.begin(); // keeps the first start
  assert.equal(d.elapsedMs, 1000);
  assert.equal(d.takeLongNotice(), false);
  t = DRAIN_NOTIFY_MS + 1;
  assert.equal(d.takeLongNotice(), true);
  assert.equal(d.takeLongNotice(), false);
  const code = d.makeCode();
  assert.equal(d.useCode("x".repeat(code.length)), false);
  // A wrong guess does not spend the owner's code.
  assert.equal(d.useCode(code), true);
  assert.equal(d.useCode(code), false);
  const again = d.makeCode();
  assert.equal(d.useCode(again.slice(1)), false);
  assert.equal(d.useCode(again), true);
  assert.equal(d.useCode(again), false);
  d.end();
  assert.equal(d.pending, false);
});

test("the install code ends after its time even when never used", () => {
  let t = 0;
  const d = new UpdateDrain(() => t);
  d.begin();
  const code = d.makeCode();
  t = 10 * 24 * 3600_000;
  assert.equal(d.useCode(code), false);
});

test("install-when-free drains while a version waits, notifies once when long, installs when free", async () => {
  let t = 0;
  const drain = new UpdateDrain(() => t);
  let state: FreeState = { ...free, chats: 1 };
  let applied = 0;
  let notices = 0;
  const w = new InstallWhenFree({ state: async () => state, available: async () => true, apply: async () => void applied++, drain, onLongDrain: () => void notices++, everyMs: 3_600_000 });
  w.set(true);
  await waitFor(async () => drain.pending);
  assert.equal(drain.pending, true);
  t = DRAIN_NOTIFY_MS + 1;
  await w.tick();
  await w.tick();
  assert.equal(notices, 1);
  assert.equal(applied, 0);
  state = free;
  assert.equal(await w.tick(), true);
  assert.equal(applied, 1);
  assert.equal(drain.pending, true, "stays on until the restart");
  w.stop();
  assert.equal(drain.pending, false);
});

test("turning install-when-free off ends the drain", async () => {
  const drain = new UpdateDrain();
  const w = new InstallWhenFree({ state: async () => ({ ...free, chats: 1 }), available: async () => true, apply: async () => undefined, drain, everyMs: 3_600_000 });
  w.set(true);
  await waitFor(async () => drain.pending);
  assert.equal(drain.pending, true);
  w.set(false);
  assert.equal(drain.pending, false);
});

test("routines that start agents are told apart", () => {
  const mk = (action: Routine["action"]) => ({ action }) as Routine;
  assert.equal(startsAgent(mk({ type: "self-work", hours: 1 })), true);
  assert.equal(startsAgent(mk({ type: "inbox-run", taskId: "x" })), true);
  assert.equal(startsAgent(mk({ type: "digest" })), false);
});

test("closing the update hours stops the drain but keeps the Install now button's code (stop and update now is never blocked)", () => {
  const d = new UpdateDrain(() => 0);
  d.begin();
  const code = d.makeCode();
  d.end(true);
  assert.equal(d.pending, false);
  assert.equal(d.useCode(code), true);
  const d2 = new UpdateDrain(() => 0);
  const c2 = d2.makeCode();
  d2.end();
  assert.equal(d2.useCode(c2), false, "a finished update drops the code");
});
