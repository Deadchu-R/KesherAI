import { test } from "node:test";
import assert from "node:assert/strict";
import { busyReasons, InstallWhenFree, isFree, nextDay, RETRY_AFTER_FAIL_MS, waitStep, type FreeState, type WaitMemory } from "./install-when-free.js";
import { UpdateDrain } from "./update-drain.js";
import { waitFor } from "./test-util.js";

/** Lets every promise step that needs no timer finish (the fake checks answer at once). */
const settle = () => new Promise((r) => setImmediate(r));

const idle: FreeState = { chats: 0, selfWork: false, downloads: 0, updating: false };

test("free only when nothing is busy", () => {
  assert.equal(isFree(idle), true);
  assert.equal(isFree({ ...idle, chats: 1 }), false);
  assert.equal(isFree({ ...idle, study: 1 }), false);
  assert.equal(isFree({ ...idle, selfWork: true }), false);
  assert.equal(isFree({ ...idle, downloads: 2 }), false);
  assert.equal(isFree({ ...idle, updating: true }), false);
});

test("waits while busy, installs once free, then stops", async () => {
  let state = { ...idle, chats: 1 };
  let applied = 0;
  const w = new InstallWhenFree({ state: async () => state, available: async () => true, apply: async () => void applied++, everyMs: 60_000 });
  w.set(true);
  await waitFor(() => w.status().blockedBy.length > 0);
  assert.equal(applied, 0);
  assert.equal(w.on, true);
  state = idle;
  assert.equal(await w.tick(), true);
  assert.equal(applied, 1);
  assert.equal(w.on, false);
});

test("does nothing without a ready version, or when off", async () => {
  let applied = 0;
  const w = new InstallWhenFree({ state: async () => idle, available: async () => false, apply: async () => void applied++, everyMs: 60_000 });
  assert.equal(await w.tick(), false);
  w.set(true);
  assert.equal(await w.tick(), false);
  w.stop();
  assert.equal(applied, 0);
});

test("writes the resume record before it installs, and installs even if writing fails", async () => {
  const order: string[] = [];
  const w = new InstallWhenFree({ state: async () => idle, available: async () => true, beforeApply: async () => { order.push("save"); throw new Error("disk full"); }, apply: async () => void order.push("apply"), everyMs: 60_000 });
  w.set(true);
  await waitFor(() => order.length === 2);
  assert.deepEqual(order, ["save", "apply"]);
});

test("a check that never answers does not stop later looks", async () => {
  let applied = 0;
  let calls = 0;
  const w = new InstallWhenFree({
    state: async () => ({ chats: 0, selfWork: false, downloads: 0, updating: false, study: 0 }),
    available: () => (++calls === 1 ? new Promise<boolean>(() => undefined) : Promise.resolve(true)),
    apply: async () => void applied++,
    everyMs: 3_600_000,
    checkEveryMs: 0,
    lookMs: 30,
  });
  w.set(true); // the first look hangs on `available`, then gives up after 30 ms
  // A look that is still running answers false; poll until the hung one has given up and this one installs.
  let started = false;
  await waitFor(async () => (started = await w.tick()));
  assert.equal(started, true);
  assert.equal(applied, 1);
  w.stop();
});

test("idle gate: a compiling editor holds the install back; a game never does", () => {
  const idle: FreeState = { chats: 0, selfWork: false, downloads: 0, updating: false };
  // Older callers may still pass gameMode: it is ignored (games must not affect updates).
  assert.equal(isFree({ ...idle, gameMode: true } as FreeState), true);
  assert.equal(isFree({ ...idle, engineBusy: 1 }), false);
  assert.deepEqual(busyReasons({ ...idle, gameMode: true, engineBusy: 2, agentTask: "x" } as FreeState), ["agent", "engine"]);
  assert.deepEqual(busyReasons({ ...idle, localRuns: 1 }), ["local-run"]);
});

test("waitStep: waits, gives up for the day after 6 h, then tries again the next day", () => {
  const m: WaitMemory = {};
  const h = 3_600_000;
  const t0 = new Date(2026, 10, 30, 9, 0).getTime();
  assert.equal(waitStep(m, t0, false, true), "idle");
  assert.equal(waitStep(m, t0, true, false), "wait");
  assert.equal(waitStep(m, t0 + 5 * h, true, false), "wait");
  assert.equal(waitStep(m, t0 + 6 * h, true, false), "give-up");
  assert.equal(m.gaveUpUntil, nextDay(t0));
  assert.equal(waitStep(m, t0 + 7 * h, true, true), "paused");
  assert.equal(waitStep(m, nextDay(t0) + 1, true, true), "install");
});

test("a waiter that gave up ends the drain and reports it; a free moment with no update runs onFree", async () => {
  let now = 0;
  let busy = true;
  let freeRuns = 0;
  const w = new InstallWhenFree({
    state: async () => ({ chats: busy ? 1 : 0, selfWork: false, downloads: 0, updating: false }),
    available: async () => !!busy,
    apply: async () => undefined,
    onFree: async () => void freeRuns++,
    everyMs: 3_600_000,
    giveUpMs: 1000,
    checkEveryMs: -1,
    now: () => now,
  });
  w.set(true);
  await waitFor(() => w.status().waitingSince !== undefined);
  assert.ok(w.status().waitingSince !== undefined);
  assert.deepEqual(w.status().blockedBy, ["chat"]);
  now = 2000;
  await w.tick();
  assert.ok(w.status().gaveUpUntil);
  busy = false;
  now = nextDay(2000) + 1;
  await w.tick();
  assert.equal(freeRuns, 1);
  w.stop();
});

test("an install that fails after it started: the drain ends, the wait comes back after an hour, with the reason", async () => {
  let t = 1_000_000;
  let applied = 0;
  const drain = new UpdateDrain(() => t);
  const w = new InstallWhenFree({ state: async () => idle, available: async () => true, apply: async () => void applied++, everyMs: 3_600_000, drain, now: () => t });
  w.set(true);
  await waitFor(() => applied === 1);
  assert.equal(w.on, false);
  assert.equal(drain.pending, true);
  // The updater tells it later (the download or the window's guard refused the installer).
  w.applyFailed("העדכון לא הותקן: x / The update was not installed: x");
  assert.equal(drain.pending, false);
  assert.equal(w.on, true);
  assert.equal(w.status().gaveUpUntil, t + RETRY_AFTER_FAIL_MS);
  assert.match(w.status().lastError ?? "", /was not installed/);
  await settle(); // the look that set(true) starts (the fake checks answer at once)
  assert.equal(await w.tick(), false);
  assert.equal(applied, 1);
  t += RETRY_AFTER_FAIL_MS + 1;
  assert.equal(await w.tick(), true);
  assert.equal(applied, 2);
  assert.equal(w.status().lastError, undefined);
  w.stop();
});

test("an install that throws at once resumes the wait too; a failure of an install it did not start changes nothing", async () => {
  const drain = new UpdateDrain();
  const w = new InstallWhenFree({ state: async () => idle, available: async () => true, apply: async () => { throw new Error("Not enough free space"); }, everyMs: 3_600_000, drain });
  w.applyFailed("from the Update now button");
  assert.equal(w.on, false);
  w.set(true);
  await waitFor(() => w.status().lastError !== undefined);
  assert.equal(w.on, true);
  assert.equal(drain.pending, false);
  assert.match(w.status().lastError ?? "", /free space/);
  w.stop();
});

test("update hours: closed hours hold the install and the drain; open hours (or no setting) install", async () => {
  let open = false;
  let applied = 0;
  const drain = new UpdateDrain();
  const w = new InstallWhenFree({ state: async () => idle, available: async () => true, apply: async () => void applied++, drain, allowed: () => open, everyMs: 3_600_000 });
  w.set(true);
  await waitFor(() => w.status().outsideHours === true);
  assert.equal(await w.tick(), false);
  assert.equal(applied, 0);
  assert.equal(drain.pending, false); // work goes on while the hours are closed
  open = true;
  assert.equal(await w.tick(), true);
  assert.equal(applied, 1);
  assert.equal(w.status().outsideHours, undefined);
});
