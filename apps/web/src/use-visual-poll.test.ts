import assert from "node:assert/strict";
import { test } from "node:test";
import { createVisualPoller, type VisualPollEnv } from "./use-visual-poll.js";

/** A fake clock and visibility state: timers fire only when `advance` moves time past them. */
function fakeEnv() {
  let now = 0;
  let hidden = false;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; at: number }>();
  const listeners = new Set<() => void>();
  const env: VisualPollEnv = {
    isHidden: () => hidden,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    onVisibilityChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      let due: { id: number; fn: () => void; at: number } | undefined;
      for (const [id, t] of timers) if (t.at <= until && (!due || t.at < due.at)) due = { id, fn: t.fn, at: t.at };
      if (!due) break;
      timers.delete(due.id);
      now = due.at;
      due.fn();
    }
    now = until;
  };
  const setHidden = (value: boolean) => {
    hidden = value;
    listeners.forEach((fn) => fn());
  };
  return { env, advance, setHidden, pending: () => timers.size, listeners: () => listeners.size };
}

test("fetches at once, then every interval while visible", () => {
  const f = fakeEnv();
  let calls = 0;
  const p = createVisualPoller(() => calls++, 1000, f.env);
  assert.equal(calls, 1, "fetches at once");
  f.advance(999);
  assert.equal(calls, 1, "no fetch before the interval");
  f.advance(1);
  assert.equal(calls, 2, "fetches on the interval");
  f.advance(1000);
  assert.equal(calls, 3);
  p.stop();
});

test("pauses while hidden and fetches exactly once on return", () => {
  const f = fakeEnv();
  let calls = 0;
  const p = createVisualPoller(() => calls++, 1000, f.env);
  f.advance(1000);
  assert.equal(calls, 2);
  f.setHidden(true);
  f.advance(10_000);
  assert.equal(calls, 2, "no fetches while hidden");
  assert.equal(f.pending(), 0, "no timer waits while hidden");
  f.setHidden(false);
  assert.equal(calls, 3, "one fetch on return");
  f.advance(999);
  assert.equal(calls, 3, "the interval restarts from the return");
  f.advance(1);
  assert.equal(calls, 4);
  p.stop();
});

test("never keeps two timers, even when visibility flaps", () => {
  const f = fakeEnv();
  let calls = 0;
  const p = createVisualPoller(() => calls++, 1000, f.env);
  assert.equal(f.pending(), 1);
  f.setHidden(true);
  assert.equal(f.pending(), 0);
  f.setHidden(false);
  assert.equal(f.pending(), 1, "one timer after returning");
  f.setHidden(true);
  f.setHidden(false);
  assert.equal(f.pending(), 1, "still one timer after flapping");
  f.advance(1000);
  assert.equal(f.pending(), 1, "the tick reschedules exactly one timer");
  p.stop();
});

test("starts hidden: no fetch until the window shows, then one fetch", () => {
  const f = fakeEnv();
  f.setHidden(true);
  let calls = 0;
  const p = createVisualPoller(() => calls++, 1000, f.env);
  assert.equal(calls, 0, "no fetch while hidden at start");
  f.advance(5000);
  assert.equal(calls, 0);
  f.setHidden(false);
  assert.equal(calls, 1, "one fetch on first show");
  p.stop();
});

test("stop clears the timer and the listener, and stops all fetches", () => {
  const f = fakeEnv();
  let calls = 0;
  const p = createVisualPoller(() => calls++, 1000, f.env);
  p.stop();
  assert.equal(f.pending(), 0, "timer cleared");
  assert.equal(f.listeners(), 0, "listener removed");
  f.advance(5000);
  assert.equal(calls, 1, "no fetch after stop");
  f.setHidden(true);
  f.setHidden(false);
  assert.equal(calls, 1, "no fetch on return after stop");
  p.stop(); // stopping twice is safe
});

test("refresh fetches now while visible and does nothing while hidden", () => {
  const f = fakeEnv();
  let calls = 0;
  const p = createVisualPoller(() => calls++, 1000, f.env);
  p.refresh();
  assert.equal(calls, 2, "refresh fetches at once");
  f.setHidden(true);
  p.refresh();
  assert.equal(calls, 2, "refresh is a no-op while hidden");
  p.stop();
});
