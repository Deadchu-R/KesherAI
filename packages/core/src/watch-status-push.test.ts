import assert from "node:assert/strict";
import test from "node:test";
import type { WatchStatusMessage } from "@kesher/shared";
import { WatchStatusPush } from "./watch-status-push.js";

/** 2026-12-06 is a Sunday; local time. */
const at = (h: number, m = 0) => new Date(2026, 11, 6, h, m).getTime();
const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "07:00" }] };

/** A pusher with fakes; `phone` false = no phone app is connected. */
function make(over: { tasks?: number; approvals?: number } = {}) {
  const sent: WatchStatusMessage[] = [];
  const st = { now: at(12), tasks: over.tasks ?? 0, approvals: over.approvals ?? 0, phone: true };
  const push = new WatchStatusPush({
    tasks: () => st.tasks,
    approvals: () => st.approvals,
    autonomousHours: () => undefined,
    quietHours: () => night,
    send: async (m) => (st.phone ? (sent.push(m), true) : false),
    now: () => st.now,
  });
  return { push, sent, st };
}

test("a status goes out once, and again only when it changes", async () => {
  const { push, sent, st } = make({ tasks: 1 });
  assert.equal(await push.refresh(), true);
  assert.equal(await push.refresh(), false, "nothing changed");
  st.approvals = 2;
  assert.equal(await push.refresh(), true);
  assert.deepEqual(sent.map((m) => [m.tasks, m.approvals, m.short]), [[1, 0, "1▶"], [1, 2, "1▶ 2!"]]);
});

test("a status no phone got is tried again; an old one is sent again after an hour", async () => {
  const { push, sent, st } = make();
  st.phone = false;
  assert.equal(await push.refresh(), false);
  st.phone = true;
  assert.equal(await push.refresh(), true, "tried again");
  st.now += 30 * 60_000;
  assert.equal(await push.refresh(), false);
  st.now += 31 * 60_000;
  assert.equal(await push.refresh(), true, "the watch's copy is half as old as it is trusted");
  assert.equal(sent.length, 2);
});

test("the schedule edge changes the status (quiet begins at 23:00)", async () => {
  const { push, sent, st } = make();
  await push.refresh();
  st.now = at(23, 5);
  assert.equal(await push.refresh(), true);
  assert.equal(sent.at(-1)!.quiet, true);
  assert.equal(sent.at(-1)!.line.en, "Nothing running · Quiet until tomorrow 07:00");
});

test("a failing count reads as zero and the message carries a time limit", async () => {
  const push = new WatchStatusPush({ tasks: async () => { throw new Error("x"); }, approvals: () => 0, autonomousHours: () => undefined, quietHours: () => undefined, send: async () => true, now: () => 1000 });
  const m = await push.message();
  assert.equal(m.tasks, 0);
  assert.ok(m.until > 1000);
});

test("a pass reads the tasks once, and two passes at once send one status", async () => {
  let reads = 0;
  const sent: WatchStatusMessage[] = [];
  const push = new WatchStatusPush({
    tasks: async () => { reads++; await new Promise((r) => setTimeout(r, 10)); return 1; },
    approvals: () => 0,
    autonomousHours: () => undefined,
    quietHours: () => undefined,
    send: async (m) => (sent.push(m), true),
    now: () => at(12),
  });
  const both = await Promise.all([push.refresh(), push.refresh()]);
  assert.deepEqual(both, [true, false], "the second one found a pass running");
  assert.equal(reads, 1);
  assert.equal(sent.length, 1);
});
