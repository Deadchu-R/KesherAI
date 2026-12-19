import { test } from "node:test";
import assert from "node:assert/strict";
import { FrameRing, frameLine, framePercentiles } from "./frame-hud";

test("framePercentiles: nearest-rank p50/p95/p99", () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual(framePercentiles(samples), { p50: 50, p95: 95, p99: 99, count: 100 });
  assert.deepEqual(framePercentiles([]), { p50: 0, p95: 0, p99: 0, count: 0 });
  assert.deepEqual(framePercentiles([16.7]), { p50: 16.7, p95: 16.7, p99: 16.7, count: 1 });
});

test("frameLine: the logged line", () => {
  assert.equal(frameLine({ p50: 16.66, p95: 33.3, p99: 50, count: 600 }), "[perf] frame p50=16.7ms p95=33.3ms p99=50.0ms n=600");
});

test("FrameRing: keeps the newest frames and drops gaps from a hidden tab", () => {
  const r = new FrameRing(3);
  for (const ms of [10, 20, 5000, 0, 30, 40]) r.push(ms);
  assert.deepEqual(r.values().sort((a, b) => a - b), [20, 30, 40]);
});
