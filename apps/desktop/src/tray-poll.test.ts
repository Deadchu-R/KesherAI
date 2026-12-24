import { test } from "node:test";
import assert from "node:assert/strict";
import { nextTrayPoll, TRAY_POLL_FAST_MS, TRAY_POLL_SLOW_MS } from "./tray-poll.js";

test("busy keeps the fast wait and resets the idle count", () => {
  assert.deepEqual(nextTrayPoll(10, true), { idlePasses: 0, delayMs: TRAY_POLL_FAST_MS });
});

test("a few idle passes stay fast, then the wait grows to 15 s and stops", () => {
  let idle = 0;
  const delays: number[] = [];
  for (let i = 0; i < 12; i++) {
    const r = nextTrayPoll(idle, false);
    idle = r.idlePasses;
    delays.push(r.delayMs);
  }
  assert.deepEqual(delays.slice(0, 3), [4000, 4000, 4000]);
  assert.ok(delays[3]! > 4000);
  for (let i = 1; i < delays.length; i++) assert.ok(delays[i]! >= delays[i - 1]!);
  assert.equal(delays.at(-1), TRAY_POLL_SLOW_MS);
  assert.ok(delays.every((d) => d <= TRAY_POLL_SLOW_MS));
});

test("the first sign of activity after backing off returns to 4 s", () => {
  const slow = nextTrayPoll(20, false);
  assert.equal(slow.delayMs, TRAY_POLL_SLOW_MS);
  assert.equal(nextTrayPoll(slow.idlePasses, true).delayMs, TRAY_POLL_FAST_MS);
});
