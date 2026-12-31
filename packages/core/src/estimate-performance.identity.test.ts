/**
 * Golden cases for the Rust port of `estimateFit`, `appleBandwidth`, `gpuBandwidth` and `estimatePerformance`
 * (apps/kesherd/crates/kesher-core/src/estimate_performance.rs): the TypeScript writes one `JSON.stringify` line
 * per case, and `cargo test` must read and write the same bytes. Made-up data only.
 * Run with `node --conditions=source --import tsx packages/core/src/estimate-performance.identity.test.ts`.
 * With `KESHER_GOLDEN_WRITE=1` it writes the fixture first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { estimateFit, estimatePerformance, gpuBandwidth, type HardwareInfo } from "@kesher/downloads";

const GB = 1024 ** 3;

/** A hardware summary with made-up facts; only the fields the four functions read. */
function hw(gpus: HardwareInfo["gpus"], opts: { cpu?: string; ramTotal?: number; unifiedMemory?: boolean } = {}): HardwareInfo {
  return {
    platform: "win32",
    cpu: opts.cpu ?? "Intel Core i7",
    ramTotal: opts.ramTotal ?? 32 * GB,
    ramFree: 16 * GB,
    gpus,
    unifiedMemory: opts.unifiedMemory ?? false,
  };
}

const gpu = (name: string, vramTotal: number) => ({ name, vramTotal, vramFree: vramTotal });

const cases: unknown[] = [];

/** One `estimateFit` case. */
function fitCase(name: string, fileBytes: number, hardware: HardwareInfo) {
  cases.push({ fn: "estimateFit", in: { name, fileBytes, hw: hardware }, out: estimateFit(fileBytes, hardware) });
}

/** One `gpuBandwidth` case. */
function bandwidthCase(name: string, hardware: HardwareInfo) {
  cases.push({ fn: "gpuBandwidth", in: { name, hw: hardware }, out: gpuBandwidth(hardware) });
}

/** One `estimatePerformance` case; `activeFraction` is omitted when undefined, as the callers do. */
function performanceCase(name: string, fileBytes: number, hardware: HardwareInfo, activeFraction?: number) {
  cases.push({
    fn: "estimatePerformance",
    in: { name, fileBytes, hw: hardware, ...(activeFraction === undefined ? {} : { activeFraction }) },
    out: estimatePerformance(fileBytes, hardware, activeFraction === undefined ? {} : { activeFraction }),
  });
}

test("estimate_performance identity cases", () => {
  // estimateFit: the three badges, the 0.9 and 0.7 boundaries, empty and zero sizes.
  const rtx4090 = hw([gpu("NVIDIA GeForce RTX 4090", 24 * GB)]);
  fitCase("fits", 10 * GB, rtx4090);
  fitCase("tight", 20 * GB, rtx4090);
  fitCase("tooBig", 60 * GB, rtx4090);
  fitCase("empty", 0, rtx4090);
  fitCase("noGpus", 1 * GB, hw([]));
  fitCase("unifiedFits", 10 * GB, hw([], { ramTotal: 32 * GB, unifiedMemory: true }));
  fitCase("unifiedTooBig", 30 * GB, hw([], { ramTotal: 32 * GB, unifiedMemory: true }));
  fitCase("huge", 1e15, rtx4090);
  fitCase("negative", -1 * GB, rtx4090);

  // gpuBandwidth: the table, the fallback, the small-VRAM cutoff, unified memory and Apple chips.
  bandwidthCase("rtx4090", rtx4090);
  bandwidthCase("rtx5090", hw([gpu("NVIDIA GeForce RTX 5090", 32 * GB)]));
  bandwidthCase("rtx5070Ti", hw([gpu("NVIDIA GeForce RTX 5070 Ti", 12 * GB)]));
  bandwidthCase("rtx5070", hw([gpu("NVIDIA GeForce RTX 5070", 12 * GB)]));
  bandwidthCase("rtx4070TiSuper", hw([gpu("NVIDIA GeForce RTX 4070 Ti SUPER", 16 * GB)]));
  bandwidthCase("rtx4070Ti", hw([gpu("NVIDIA GeForce RTX 4070 Ti", 12 * GB)]));
  bandwidthCase("rtx4070Super", hw([gpu("NVIDIA GeForce RTX 4070 SUPER", 12 * GB)]));
  bandwidthCase("rtx4060Ti", hw([gpu("NVIDIA GeForce RTX 4060 Ti", 8 * GB)]));
  bandwidthCase("rtx3090", hw([gpu("NVIDIA GeForce RTX 3090", 24 * GB)]));
  bandwidthCase("rtx2080Ti", hw([gpu("NVIDIA GeForce RTX 2080 Ti", 11 * GB)]));
  bandwidthCase("unknownCard", hw([gpu("NVIDIA GeForce RTX 9999", 16 * GB)]));
  bandwidthCase("smallVram", hw([gpu("NVIDIA GeForce RTX 4090", 1 * GB)]));
  bandwidthCase("noGpus", hw([]));
  bandwidthCase("bestByVram", hw([gpu("NVIDIA GeForce RTX 4090", 8 * GB), gpu("NVIDIA GeForce RTX 3090", 24 * GB)]));
  bandwidthCase("amd7900xtx", hw([gpu("AMD Radeon RX 7900 XTX", 24 * GB)]));
  bandwidthCase("amd9070", hw([gpu("AMD Radeon RX 9070", 16 * GB)]));
  bandwidthCase("intelB580", hw([gpu("Intel Arc B580", 12 * GB)]));
  bandwidthCase("hebrewName", hw([gpu("כרטיס גרפי RTX 4090", 24 * GB)]));
  bandwidthCase("unifiedM4", hw([], { cpu: "Apple M4", unifiedMemory: true }));
  bandwidthCase("unifiedM4Max", hw([], { cpu: "Apple M4 Max", unifiedMemory: true }));
  bandwidthCase("unifiedM4Pro", hw([], { cpu: "Apple M4 Pro", unifiedMemory: true }));
  bandwidthCase("unifiedM4Ultra", hw([], { cpu: "Apple M4 Ultra", unifiedMemory: true }));
  bandwidthCase("unifiedOther", hw([], { cpu: "Apple M3", unifiedMemory: true }));
  bandwidthCase("unifiedSpark", hw([gpu("NVIDIA GB10", 128 * GB)], { cpu: "Apple M4", unifiedMemory: true }));
  bandwidthCase("unifiedSparkName", hw([gpu("NVIDIA DGX Spark", 128 * GB)], { cpu: "Apple M4", unifiedMemory: true }));

  // estimatePerformance: the downloader test's shapes, plus the edges.
  const desktop = hw([gpu("NVIDIA GeForce RTX 4090", 24 * GB)], { ramTotal: 64 * GB });
  performanceCase("small", 2.5 * GB, desktop);
  performanceCase("mid", 9 * GB, desktop);
  performanceCase("moe", 18.6 * GB, desktop, 0.11);
  performanceCase("dense30", 18.6 * GB, desktop);
  performanceCase("huge", 120 * GB, desktop);
  performanceCase("empty", 0, desktop);
  performanceCase("zeroSize", 0, hw([]));
  performanceCase("noGpus", 1 * GB, hw([]));
  performanceCase("unifiedM4", 9 * GB, hw([], { cpu: "Apple M4", ramTotal: 32 * GB, unifiedMemory: true }));
  performanceCase("unifiedM4Max", 9 * GB, hw([], { cpu: "Apple M4 Max", ramTotal: 64 * GB, unifiedMemory: true }));
  performanceCase("activeClampedLow", 18.6 * GB, desktop, 0.001);
  performanceCase("activeClampedHigh", 18.6 * GB, desktop, 2);
  performanceCase("activeZero", 18.6 * GB, desktop, 0);
  performanceCase("hugeSize", 1e15, desktop);
  performanceCase("negativeSize", -1 * GB, desktop);
  performanceCase("hebrewCpu", 9 * GB, hw([gpu("NVIDIA GeForce RTX 4090", 24 * GB)], { cpu: "מעבד עברי" }));

  // appleBandwidth is not exported: its tiers show through gpuBandwidth on unified memory.
  for (const [name, cpu] of [
    ["ultra", "Apple M4 Ultra"],
    ["max", "Apple M4 Max"],
    ["pro", "Apple M4 Pro"],
    ["m4", "Apple M4"],
    ["m3", "Apple M3"],
    ["hebrew", "מעבד"],
    ["empty", ""],
  ] as const) {
    bandwidthCase(`apple-${name}`, hw([], { cpu, unifiedMemory: true }));
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    writeGolden("estimate_performance", cases);
  } else {
    assert.deepEqual(readGolden("estimate_performance"), JSON.parse(JSON.stringify(cases)));
  }
});
