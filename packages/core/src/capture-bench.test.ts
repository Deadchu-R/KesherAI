import { test } from "node:test";
import assert from "node:assert/strict";
import { benchLine, percentile, summarizeBench } from "./capture-bench.js";

test("percentile: nearest rank, empty gives 0", () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([10, 20, 30, 40], 50), 20);
  assert.equal(percentile([10, 20, 30, 40], 95), 40);
  assert.equal(percentile([5], 95), 5);
});

test("summarizeBench: fps over wall time, failed frames left out of latency and size, CPU share, GPU", () => {
  const samples = [
    { ms: 200, bytes: 100 * 1024 },
    { ms: 300, bytes: 100 * 1024 },
    { ms: 5000, bytes: 0 },
    { ms: 250, bytes: 50 * 1024 },
  ];
  const r = summarizeBench(samples, 6000, 1500, [20, 40]);
  assert.deepEqual([r.frames, r.ok, r.fps, r.p50, r.worst], [4, 3, 0.5, 250, 300]);
  assert.equal(r.avgKb, 83.3);
  assert.equal(r.cpuShare, 0.25);
  assert.deepEqual(r.gpuPercent, { avg: 30, max: 40 });
  assert.equal(summarizeBench(samples, 6000, 0).gpuPercent, undefined);
});

test("summarizeBench and benchLine: no picture at all is said plainly", () => {
  const r = summarizeBench([{ ms: 10, bytes: 0 }], 10, 1, [], "Open the project in Unity first");
  assert.equal(r.ok, 0);
  assert.equal(benchLine("Unity", 1280, r), "Unity: no picture (Open the project in Unity first)");
  const ok = summarizeBench([{ ms: 200, bytes: 2048 }], 250, 25);
  assert.equal(benchLine("Godot", 0, ok), "Godot full size: 4 fps, 200 ms median (p95 200), 2 KB, CPU 0.1 core");
});
