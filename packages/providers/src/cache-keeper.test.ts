import assert from "node:assert/strict";
import test from "node:test";
import { CacheKeeper, MAX_IDLE_KEEPALIVES, type KeepAliveResult, type KeeperClock } from "./cache-keeper.js";
import type { CacheTtlMode } from "./cache-ttl.js";

/** A hand-driven clock: `run()` fires the next timer after moving the time to it. */
function fakeClock(): KeeperClock & { t: number; timers: Array<{ at: number; fn: () => void; live: boolean }>; run: () => Promise<boolean> } {
  const c = {
    t: 0,
    timers: [] as Array<{ at: number; fn: () => void; live: boolean }>,
    now: () => c.t,
    setTimer: (fn: () => void, ms: number) => {
      const timer = { at: c.t + ms, fn, live: true };
      c.timers.push(timer);
      return timer;
    },
    clearTimer: (timer: unknown) => void ((timer as { live: boolean } | undefined) && ((timer as { live: boolean }).live = false)),
    run: async () => {
      const next = c.timers.filter((x) => x.live).sort((a, b) => a.at - b.at)[0];
      if (!next) return false;
      next.live = false;
      c.t = next.at;
      next.fn();
      await new Promise((r) => setImmediate(r));
      return true;
    },
  };
  return c;
}

const MIN = 60_000;

test("an idle chat is kept alive at 4 and 8 minutes, then switches to the 1h TTL, then stops", async () => {
  const clock = fakeClock();
  const kept: KeepAliveResult[] = [];
  const sent: Array<{ at: number; mode: CacheTtlMode }> = [];
  const k = new CacheKeeper((r) => kept.push(r), clock);
  assert.equal(k.begin("m|main"), "5m");
  k.end("m|main", true, async (mode) => {
    sent.push({ at: clock.t, mode });
    return { cache_read_input_tokens: 5000, cache_creation_input_tokens: mode === "1h" ? 5000 : 0 };
  });
  while (await clock.run());
  assert.deepEqual(sent, [
    { at: 4 * MIN, mode: "5m" },
    { at: 8 * MIN, mode: "5m" },
    { at: 12 * MIN, mode: "1h" },
  ]);
  assert.equal(sent.length, MAX_IDLE_KEEPALIVES);
  assert.deepEqual(kept.map((r) => r.action), ["keep-alive", "keep-alive", "switch-1h"]);
  assert.equal(k.waiting("m|main"), false);
  // A real call 30 minutes later finds the 1h prefix still warm and keeps its TTL.
  clock.t = 42 * MIN;
  assert.equal(k.begin("m|main"), "1h");
});

test("a prompt that was not cached is never kept alive", async () => {
  const clock = fakeClock();
  let calls = 0;
  const k = new CacheKeeper(undefined, clock);
  k.begin("m|main");
  k.end("m|main", false, async () => (calls++, {}));
  while (await clock.run());
  assert.equal(calls, 0);
});

test("a new real call stops the waiting keep-alive and starts the count again", async () => {
  const clock = fakeClock();
  let calls = 0;
  const k = new CacheKeeper(undefined, clock);
  const send = async () => (calls++, {});
  k.begin("m|main");
  k.end("m|main", true, send);
  clock.t = 2 * MIN;
  k.begin("m|main");
  assert.equal(k.waiting("m|main"), false);
  k.end("m|main", true, send);
  await clock.run();
  // Only the second call's timer fired, 4 minutes after the second call.
  assert.equal(calls, 1);
  assert.equal(clock.t, 6 * MIN);
});

test("a failed keep-alive stops and the next call starts cold in 5m", async () => {
  const clock = fakeClock();
  const k = new CacheKeeper(undefined, clock);
  k.begin("m|main");
  k.end("m|main", true, async () => {
    throw new Error("429");
  });
  await clock.run();
  assert.equal(k.waiting("m|main"), false);
  assert.equal(await clock.run(), false);
  assert.equal(k.begin("m|main"), "5m");
});

test("keys are separate: stopping one leaves the other", () => {
  const clock = fakeClock();
  const k = new CacheKeeper(undefined, clock);
  for (const key of ["a|main", "b|helper"]) {
    k.begin(key);
    k.end(key, true, async () => ({}));
  }
  k.stop("a|main");
  assert.equal(k.waiting("a|main"), false);
  assert.equal(k.waiting("b|helper"), true);
  k.stop();
  assert.equal(k.waiting("b|helper"), false);
});
