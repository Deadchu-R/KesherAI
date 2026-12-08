import assert from "node:assert/strict";
import test from "node:test";
import { bestRow, machineFromHardware, moeBenchArgs, parseMoeBench, runMoeSweep, sweepValues, type BenchSpawner } from "./moe-bench.js";

/** A llama-bench `-o json` output as the real tool prints it (a log line first, one row for reading, one for writing). */
const SAMPLE = `load_backend: loaded CUDA backend
[
  {"build_commit": "abc123", "model_type": "qwen3moe 30B.A3B Q4_K - Medium", "n_gpu_layers": 99, "n_cpu_moe": 20, "n_prompt": 512, "n_gen": 0, "n_depth": 0, "avg_ts": 812.456, "stddev_ts": 3.2},
  {"build_commit": "abc123", "model_type": "qwen3moe 30B.A3B Q4_K - Medium", "n_gpu_layers": 99, "n_cpu_moe": 20, "n_prompt": 0, "n_gen": 64, "n_depth": 0, "avg_ts": 41.234, "stddev_ts": 0.4}
]
`;

test("parseMoeBench reads reading and writing speed and ignores log lines", () => {
  assert.deepEqual(parseMoeBench(SAMPLE), { pp: 812, tg: 41.2 });
});

test("parseMoeBench gives nothing for broken or empty output", () => {
  assert.deepEqual(parseMoeBench(""), {});
  assert.deepEqual(parseMoeBench("[ not json ]"), {});
  assert.deepEqual(parseMoeBench('{"avg_ts": 5}'), {});
  assert.deepEqual(parseMoeBench('[{"n_gen": 64, "avg_ts": 0}, {"n_gen": 64}, null]'), {});
});

test("moeBenchArgs builds one run with the value and the context type", () => {
  assert.deepEqual(moeBenchArgs("/m/a.gguf", 12, "q8_0"), ["-m", "/m/a.gguf", "-p", "512", "-n", "64", "-r", "2", "-fa", "1", "-ncmoe", "12", "-ctk", "q8_0", "-ctv", "q8_0", "-o", "json"]);
  assert.ok(!moeBenchArgs("/m/a.gguf", 0).includes("-ctk"));
});

test("sweepValues stays inside the layers, has the plan in the middle and at most five values", () => {
  assert.deepEqual(sweepValues(20, 48), [16, 18, 20, 22, 24]);
  assert.deepEqual(sweepValues(0, 48), [0, 2, 4]);
  assert.deepEqual(sweepValues(47, 48), [43, 45, 47]);
  assert.deepEqual(sweepValues(5, 0), [0]);
});

test("bestRow takes the fastest writer, fewer processor layers on a tie, and skips failures", () => {
  assert.equal(bestRow([]), undefined);
  assert.equal(bestRow([{ nCpuMoe: 3, failed: true }]), undefined);
  const best = bestRow([{ nCpuMoe: 10, tg: 30 }, { nCpuMoe: 6, tg: 40 }, { nCpuMoe: 4, tg: 40 }, { nCpuMoe: 2, failed: true, tg: 99 }]);
  assert.equal(best?.nCpuMoe, 4);
});

/** A spawner that answers from the `-ncmoe` value in its arguments and records the calls. */
function fakeSpawner(tgByValue: Record<number, number | "fail">): { spawn: BenchSpawner; calls: string[][] } {
  const calls: string[][] = [];
  const spawn: BenchSpawner = async (args) => {
    calls.push(args);
    const v = Number(args[args.indexOf("-ncmoe") + 1]);
    const tg = tgByValue[v];
    if (tg === "fail" || tg === undefined) throw new Error("out of memory");
    return `[{"n_prompt":512,"n_gen":0,"avg_ts":500},{"n_prompt":0,"n_gen":64,"avg_ts":${tg}}]`;
  };
  return { spawn, calls };
}

test("runMoeSweep measures every value, marks a failure and picks the best", async () => {
  const { spawn, calls } = fakeSpawner({ 2: "fail", 4: 20, 6: 35 });
  const steps: number[] = [];
  const r = await runMoeSweep({ spawn, modelPath: "/m/a.gguf", values: [2, 4, 6], onStep: (s) => steps.push(s.done) });
  assert.equal(calls.length, 3);
  assert.deepEqual(steps, [1, 2, 3]);
  assert.deepEqual(r.rows[0], { nCpuMoe: 2, failed: true });
  assert.equal(r.best?.nCpuMoe, 6);
  assert.equal(r.stoppedEarly, false);
});

test("runMoeSweep ends early when a game starts, keeping what was measured", async () => {
  const { spawn, calls } = fakeSpawner({ 2: 10, 4: 20, 6: 30 });
  let asked = 0;
  const r = await runMoeSweep({ spawn, modelPath: "/m/a.gguf", values: [2, 4, 6], allowed: async () => ++asked <= 1 });
  assert.equal(calls.length, 1);
  assert.equal(r.stoppedEarly, true);
  assert.equal(r.best?.nCpuMoe, 2);
});

test("runMoeSweep rejects when stopped", async () => {
  const { spawn } = fakeSpawner({ 2: 10 });
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(runMoeSweep({ spawn, modelPath: "/m/a.gguf", values: [2], signal: ctrl.signal }), /Stopped/);
});

test("machineFromHardware: NVIDIA, no card, Apple, AMD", () => {
  const GIB = 1024 ** 3;
  const nv = machineFromHardware({ ramFree: 90 * GIB, unifiedMemory: false, gpus: [{ vramFree: 8 * GIB, vendor: "nvidia" }, { vramFree: 22.4 * GIB, vendor: "nvidia" }] }, 32);
  assert.deepEqual(nv, { kind: "nvidia", vramGb: 22.4, ramGb: 90, cpuThreads: 32 });
  assert.equal(machineFromHardware({ ramFree: 16 * GIB, unifiedMemory: false, gpus: [] }, 8).kind, "cpu");
  assert.equal(machineFromHardware({ ramFree: 16 * GIB, unifiedMemory: true, gpus: [] }, 8).kind, "apple");
  assert.equal(machineFromHardware({ ramFree: 16 * GIB, unifiedMemory: false, gpus: [{ vramFree: GIB, vendor: "amd" }] }, 0).cpuThreads, 1);
});
