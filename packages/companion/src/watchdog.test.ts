import test from "node:test";
import assert from "node:assert/strict";
import { MAX_RESTARTS, RESTART_WAITS_MS, RESTART_WINDOW_MS, Watchdog } from "./watchdog.js";

test("a running KesherAI needs nothing", () => {
  const w = new Watchdog();
  assert.deepEqual(w.tick(true, 0), { kind: "ok" });
});

test("the first restart waits 10 s from the first sample that saw it down", () => {
  const w = new Watchdog();
  assert.deepEqual(w.tick(false, 1000), { kind: "wait", msLeft: RESTART_WAITS_MS[0] });
  assert.deepEqual(w.tick(false, 6000), { kind: "wait", msLeft: 5000 });
  assert.deepEqual(w.tick(false, 11_000), { kind: "restart", attempt: 1 });
});

test("the waits grow: 30 s then 2 min after the previous try", () => {
  const w = new Watchdog();
  w.tick(false, 0);
  assert.equal(w.tick(false, 10_000).kind, "restart");
  assert.deepEqual(w.tick(false, 20_000), { kind: "wait", msLeft: 20_000 });
  assert.deepEqual(w.tick(false, 40_000), { kind: "restart", attempt: 2 });
  assert.deepEqual(w.tick(false, 100_000), { kind: "wait", msLeft: 60_000 });
  assert.deepEqual(w.tick(false, 160_000), { kind: "restart", attempt: 3 });
});

test("after three restarts in an hour it gives up once, then stays idle", () => {
  const w = new Watchdog();
  let t = 0;
  w.tick(false, t);
  for (let i = 0; i < MAX_RESTARTS; i++) {
    t += RESTART_WAITS_MS[i]!;
    assert.deepEqual(w.tick(false, t), { kind: "restart", attempt: i + 1 });
  }
  assert.deepEqual(w.tick(false, t + 1000), { kind: "gave-up" });
  assert.deepEqual(w.tick(false, t + 2000), { kind: "idle" });
});

test("the limit is per rolling hour: old restarts stop counting", () => {
  const w = new Watchdog();
  let t = 0;
  w.tick(false, t);
  for (let i = 0; i < MAX_RESTARTS; i++) {
    t += RESTART_WAITS_MS[i]!;
    w.tick(false, t);
  }
  assert.equal(w.tick(false, t + 1).kind, "gave-up");
  const later = t + RESTART_WINDOW_MS + 1;
  assert.equal(w.usage(later).used, 0);
  // Still down after the hour: the count is clear, so it tries again at once (attempt 1).
  assert.deepEqual(w.tick(false, later), { kind: "restart", attempt: 1 });
});

test("a KesherAI that comes back resets the crash clock but the hour's restarts still count", () => {
  const w = new Watchdog();
  w.tick(false, 0);
  assert.equal(w.tick(false, 10_000).kind, "restart");
  assert.equal(w.tick(true, 12_000).kind, "ok");
  assert.deepEqual(w.tick(false, 100_000), { kind: "wait", msLeft: 30_000 });
  assert.equal(w.usage(100_000).used, 1);
});

test("a stop the user asked for is not repaired until it is started again", () => {
  const w = new Watchdog();
  w.userStopped();
  assert.deepEqual(w.tick(false, 0), { kind: "idle" });
  assert.deepEqual(w.tick(false, 999_999), { kind: "idle" });
  w.userStarted();
  assert.equal(w.tick(false, 1_000_000).kind, "wait");
});

test("an update in progress holds the watchdog, then it watches again", () => {
  const w = new Watchdog();
  w.pauseFor(0, 60_000);
  assert.deepEqual(w.tick(false, 30_000), { kind: "idle" });
  assert.equal(w.tick(false, 61_000).kind, "wait");
});

test("starting by hand forgets the give-up", () => {
  const w = new Watchdog();
  let t = 0;
  w.tick(false, t);
  for (let i = 0; i < MAX_RESTARTS; i++) {
    t += RESTART_WAITS_MS[i]!;
    w.tick(false, t);
  }
  assert.equal(w.tick(false, t + 1).kind, "gave-up");
  w.userStarted();
  assert.equal(w.usage(t + 2).used, 0);
});
