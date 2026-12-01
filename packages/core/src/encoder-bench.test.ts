import { test } from "node:test";
import assert from "node:assert/strict";
import { benchLines, benchRow, benchSource, cpuPercent } from "./encoder-bench.js";

const t = (user: number, idle: number) => ({ user, nice: 0, sys: 0, idle, irq: 0 });

test("cpuPercent: the whole processor's busy share between two readings", () => {
  assert.equal(cpuPercent([t(0, 0), t(0, 0)], [t(50, 50), t(10, 90)]), 30);
  assert.equal(cpuPercent([t(5, 5)], [t(5, 5)]), 0, "no time passed");
  assert.equal(cpuPercent([t(0, 0)], [t(1, 1), t(1, 1)]), 0, "cores that do not match");
  assert.equal(cpuPercent([], []), 0);
});

test("benchRow and benchLines: seconds, times real time, CPU; a failed encoder says why", () => {
  const r = benchRow("h264_nvenc", 10, 2100, 9);
  assert.deepEqual([r.seconds, r.speed, r.cpuPercent], [2.1, 4.8, 9]);
  const lines = benchLines([r, { encoder: "h264_amf", error: "does not work on this computer" }], 10, (id) => (id === "h264_nvenc" ? "NVIDIA" : id));
  assert.deepEqual(lines, ["NVIDIA: 2.1 s for 10 s of 1080p (4.8x real time), CPU 9 %", "h264_amf: does not work on this computer"]);
  assert.ok(benchSource(10).join(" ").includes("1920x1080:rate=30:duration=10"));
});
