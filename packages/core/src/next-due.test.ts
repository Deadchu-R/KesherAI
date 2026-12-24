import { test } from "node:test";
import assert from "node:assert/strict";
import { NextDue } from "./next-due.js";

test("one wake-up follows the deadline and is cancelled when the list becomes empty", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let wakes = 0;
  const timer = new NextDue(() => { wakes++; });
  timer.plan(900, 0);
  timer.plan(500, 0);
  t.mock.timers.tick(499);
  assert.equal(wakes, 0);
  t.mock.timers.tick(1);
  assert.equal(wakes, 1);
  timer.plan(800, 500);
  timer.plan(undefined, 500);
  t.mock.timers.tick(1_200_000);
  assert.equal(wakes, 1);
});

test("long waits stay within Node's limit and check the clock at least every ten minutes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timeouts = t.mock.method(globalThis, "setTimeout");
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const interval = 10 * 60_000;
  const due = 30 * 86_400_000;
  const checks: number[] = [];
  const timer = new NextDue(() => {
    checks.push(elapsed);
    timer.plan(due, elapsed);
  });
  timer.plan(undefined, elapsed);
  assert.equal(timeouts.mock.callCount(), 0);
  timer.plan(due, elapsed);
  elapsed = interval - 1;
  t.mock.timers.tick(elapsed);
  timer.plan(due, elapsed);
  assert.deepEqual(checks, []);
  elapsed++;
  t.mock.timers.tick(1);
  assert.deepEqual(checks, [interval], "replanning does not postpone the safety check");
  elapsed += interval;
  t.mock.timers.tick(interval);
  assert.deepEqual(checks, [interval, 2 * interval]);
  assert.ok(timeouts.mock.calls.every(({ arguments: [, delay] }) =>
    typeof delay === "number" && delay >= 1 && delay <= interval && delay <= 2 ** 31 - 1));
  timer.stop();
});
