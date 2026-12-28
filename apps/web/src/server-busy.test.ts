import { test } from "node:test";
import assert from "node:assert/strict";
import { onReach, PROBE_MS, reportReach, reportTimeout, serverReach, setHealthProbe, watchRead } from "./server-busy";

/** Lets the health question's answer arrive. */
const tick = () => new Promise<void>((r) => setImmediate(r));

test("the strip's state: a failure shows it, a stop is ignored, any answer clears it", () => {
  const seen: string[] = [];
  const stop = onReach((s) => seen.push(s));
  reportReach("aborted", 1);
  assert.equal(serverReach().state, "ok");
  reportReach("timeout", 5);
  reportReach("timeout", 9);
  assert.deepEqual(serverReach(), { state: "timeout", since: 5 });
  reportReach("offline", 10);
  reportReach(undefined, 11);
  assert.deepEqual(serverReach(), { state: "ok", since: 0 });
  stop();
  reportReach("offline", 12);
  assert.deepEqual(seen, ["timeout", "offline", "ok"]);
  reportReach(undefined);
});

test("a read that waits past the slow limit shows 'slow' until it ends; a hard failure beats it", async () => {
  const fired: Array<() => void> = [];
  const timers = { set: (fn: () => void) => (fired.push(fn), fired.length - 1), clear: () => undefined };
  const seen: string[] = [];
  const stop = onReach((s) => seen.push(s));
  const done = watchRead(() => 100, timers);
  assert.equal(serverReach().state, "ok");
  fired[0]!();
  await tick();
  assert.deepEqual(serverReach(), { state: "slow", since: 100 });
  reportReach("timeout", 200);
  assert.equal(serverReach().state, "timeout");
  reportReach(undefined, 300);
  assert.equal(serverReach().state, "slow");
  done();
  assert.deepEqual(serverReach(), { state: "ok", since: 0 });
  assert.deepEqual(seen, ["slow", "timeout", "slow", "ok"]);
  stop();
});

test("a read that ends before the slow limit never shows the strip", () => {
  const timers = { set: () => 1, clear: () => undefined };
  const done = watchRead(() => 1, timers);
  done();
  assert.equal(serverReach().state, "ok");
});

test("a slow read while /api/health answers never shows the strip; it asks again, and shows it once health stops answering", async () => {
  let up = true;
  let asked = 0;
  setHealthProbe(async () => (asked++, up));
  const fired: Array<() => void> = [];
  const timers = { set: (fn: () => void) => (fired.push(fn), fired.length - 1), clear: () => undefined };
  const done = watchRead(() => 7, timers);
  const other = watchRead(() => 7, timers);
  fired[0]!();
  fired[1]!();
  await tick();
  assert.equal(serverReach().state, "ok");
  assert.equal(asked, 1, "one question for reads that wait together");
  await reportTimeout();
  assert.equal(serverReach().state, "ok", "a timed-out read is not a busy computer while health answers");
  up = false;
  fired[2]!();
  await tick();
  assert.equal(serverReach().state, "slow");
  done();
  other();
  assert.equal(serverReach().state, "ok");
  await reportTimeout(() => 9);
  assert.equal(serverReach().state, "timeout");
  reportReach(undefined);
  setHealthProbe(undefined);
});

test("a read that ends while health is still being asked leaves no strip", async () => {
  let answer: (v: boolean) => void = () => undefined;
  setHealthProbe(() => new Promise<boolean>((r) => (answer = r)));
  const fired: Array<() => void> = [];
  const done = watchRead(() => 1, { set: (fn) => fired.push(fn), clear: () => undefined });
  fired[0]!();
  done();
  answer(false);
  await tick();
  assert.equal(serverReach().state, "ok");
  setHealthProbe(undefined);
});

/**
 * The real timing on a made-up clock: a read that takes `readMs` while `/api/health` answers after `healthMs` (or
 * never within its limit).
 *
 * @returns Every state the strip showed.
 */
async function timeline(readMs: number, healthMs: number): Promise<string[]> {
  let now = 0;
  const due: Array<{ at: number; run: () => void; id: number }> = [];
  let ids = 0;
  const after = (run: () => void, ms: number) => (due.push({ at: now + ms, run, id: ++ids }), ids);
  const clear = (id: unknown) => {
    const i = due.findIndex((d) => d.id === id);
    if (i >= 0) due.splice(i, 1);
  };
  setHealthProbe(() => new Promise<boolean>((r) => after(() => r(healthMs <= PROBE_MS), Math.min(healthMs, PROBE_MS))));
  const seen: string[] = [];
  const stop = onReach((s) => seen.push(s));
  const done = watchRead(() => now, { set: after, clear });
  after(done, readMs);
  while (due.length) {
    due.sort((a, b) => a.at - b.at || a.id - b.id);
    const next = due.shift()!;
    now = next.at;
    next.run();
    await tick();
  }
  stop();
  setHealthProbe(undefined);
  return seen;
}

test("a 6 s health-page read does not show the strip", async () => {
  assert.deepEqual(await timeline(6_000, 100), []);
});

test("a slow relay (every answer late, /api/health within its limit) does not show the strip", async () => {
  assert.deepEqual(await timeline(12_000, 3_000), []);
});

test("a computer that does not even answer /api/health in time shows it, and it goes when the read ends", async () => {
  assert.deepEqual(await timeline(20_000, 60_000), ["slow", "ok"]);
});
