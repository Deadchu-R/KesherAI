import assert from "node:assert/strict";
import test from "node:test";
import type { GgufMoeHeader } from "./gguf-moe.js";
import { checkLoadSettings } from "./model-args.js";
import { detectHardwareProfile, planMoeOffload, supportsMoeCache, type MoeMachine } from "./moe-offload.js";

const GIB = 1024 ** 3;
/** A header with sizes in GiB (Qwen-like 35B-A3B at about 4 bits, and a gpt-oss-120B-like model). */
const header = (totalGb: number, expertsGb: number, blocks: number, experts = 128): GgufMoeHeader => ({
  arch: "x", blockCount: blocks, expertCount: experts, expertUsedCount: experts ? 8 : 0, contextLength: 131072, embeddingLength: 2880,
  headCount: 64, headCountKv: 8, tensorCount: 100, totalBytes: totalGb * GIB, expertBytes: expertsGb * GIB, nonExpertBytes: (totalGb - expertsGb) * GIB,
});
const gpu = (vramGb: number, ramGb = 96): MoeMachine => ({ kind: "nvidia", vramGb, ramGb, cpuThreads: 32 });
const small = header(21, 19, 40);
const big = header(63, 60, 36);

test("3090 24 GB: a 21 GB MoE fits whole, no --n-cpu-moe", () => {
  const p = planMoeOffload(small, gpu(24));
  assert.equal(p.nCpuMoe, 0);
  assert.ok(p.fits);
  assert.ok(!p.flags.includes("--n-cpu-moe"));
  assert.deepEqual(p.flags.slice(p.flags.indexOf("-fa"), p.flags.indexOf("-fa") + 2), ["-fa", "on"]);
});

test("3090 24 GB + 96 GB RAM: a 63 GB MoE keeps some expert layers on the GPU, the rest on the CPU", () => {
  const p = planMoeOffload(big, gpu(24));
  assert.ok(p.nCpuMoe > 20 && p.nCpuMoe < 36, `got ${p.nCpuMoe}`);
  assert.ok(p.fits);
  assert.equal(p.flags[p.flags.indexOf("--n-cpu-moe") + 1], String(p.nCpuMoe));
  assert.equal(checkLoadSettings(p.settings), undefined);
  assert.match(p.reason.en, /expert layers on the GPU/);
  assert.match(p.reason.he, /שכבות מומחים/);
});

test("a smaller card moves more layers to the CPU", () => {
  const n12 = planMoeOffload(big, gpu(12)).nCpuMoe;
  const n24 = planMoeOffload(big, gpu(24)).nCpuMoe;
  const n48 = planMoeOffload(big, gpu(48)).nCpuMoe;
  assert.ok(n12 > n24 && n24 > n48, `${n12} ${n24} ${n48}`);
});

test("not enough RAM for the CPU part: does not fit, says so", () => {
  const p = planMoeOffload(big, gpu(24, 32));
  assert.equal(p.fits, false);
  assert.match(p.reason.en, /Not enough memory/);
});

test("a long context switches the context memory to q8_0", () => {
  const p = planMoeOffload(small, gpu(24), { ctx: 65536 });
  assert.equal(p.settings.kv, "q8_0");
  assert.ok(p.flags.includes("q8_0"));
});

test("no GPU: no split, -ngl 0, no flash attention", () => {
  const p = planMoeOffload(small, { kind: "cpu", vramGb: 0, ramGb: 64, cpuThreads: 16 });
  assert.equal(p.nCpuMoe, 0);
  assert.deepEqual(p.flags.slice(0, 2), ["-ngl", "0"]);
  assert.ok(!p.flags.includes("-fa"));
  assert.ok(!p.flags.includes("--n-cpu-moe"));
});

test("Apple unified memory: no split", () => {
  const p = planMoeOffload(big, { kind: "apple", vramGb: 0, ramGb: 96, cpuThreads: 12 });
  assert.equal(p.nCpuMoe, 0);
  assert.ok(p.fits);
  assert.ok(!p.flags.includes("--n-cpu-moe"));
});

test("a dense model gets no --n-cpu-moe", () => {
  const p = planMoeOffload(header(14, 0, 40, 0), gpu(24));
  assert.equal(p.moe, false);
  assert.equal(p.nCpuMoe, 0);
  assert.ok(!p.flags.includes("--n-cpu-moe"));
});

test("useOverride gives the same split as an -ot pattern", () => {
    const p = planMoeOffload(big, gpu(24), { useOverride: true });
    assert.ok(!p.flags.includes("--n-cpu-moe"));
    const pattern = p.flags[p.flags.indexOf("-ot") + 1]!;
    assert.match(pattern, /^blk\\\.\(0\|1\|/);
    assert.ok(pattern.endsWith("=CPU"));
  });

  test("detectHardwareProfile: RTX 3090 SM86 24 GB + 94 GB RAM caps dense VRAM at 22.5 GB", () => {
    const p = detectHardwareProfile({ vramTotal: 24 * GIB, computeCap: 8.6 }, 94 * GIB);
    assert.equal(p.vramTotalGb, 24);
    assert.equal(p.ramTotalGb, 94);
    assert.equal(p.computeCap, 8.6);
    assert.equal(p.denseVramCapGb, 22.5);
  });

  test("detectHardwareProfile: RTX 3090 SM86 24 GB + 64 GB RAM has no cap", () => {
    const p = detectHardwareProfile({ vramTotal: 24 * GIB, computeCap: 8.6 }, 64 * GIB);
    assert.equal(p.denseVramCapGb, undefined);
  });

  test("detectHardwareProfile: RTX 4090 SM89 24 GB + 94 GB RAM has no cap", () => {
    const p = detectHardwareProfile({ vramTotal: 24 * GIB, computeCap: 8.9 }, 94 * GIB);
    assert.equal(p.denseVramCapGb, undefined);
  });

  test("detectHardwareProfile: no GPU returns zero VRAM and no cap", () => {
    const p = detectHardwareProfile(undefined, 94 * GIB);
    assert.equal(p.vramTotalGb, 0);
    assert.equal(p.denseVramCapGb, undefined);
  });

test("the expert cache: only on a build that lists it, only from video memory no layer uses", () => {
  assert.equal(supportsMoeCache("  -ncmoe, --n-cpu-moe N\n  --moe-cache-mib N   expert cache"), true);
  assert.equal(supportsMoeCache("  -ncmoe, --n-cpu-moe N"), false);
  const without = planMoeOffload(big, gpu(24));
  const withIt = planMoeOffload(big, gpu(24), { moeCache: true });
  assert.ok(!without.flags.includes("--moe-cache-mib"));
  assert.equal(withIt.nCpuMoe, without.nCpuMoe);
  const mib = Number(withIt.flags[withIt.flags.indexOf("--moe-cache-mib") + 1]);
  assert.ok(withIt.flags.includes("--moe-cache-mib") && mib >= 256 && mib <= (60 * 1024) / 10, `got ${mib}`);
  assert.equal(checkLoadSettings(withIt.settings), undefined);
  assert.ok(!planMoeOffload(small, gpu(24), { moeCache: true }).flags.includes("--moe-cache-mib"));
});
