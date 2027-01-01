import { test } from "node:test";
/**
 * Golden cases for the Rust port of `estimateFit`, `gpuBandwidth` and `estimatePerformance`
 * (apps/kesherd/crates/kesher-core/src/estimate_performance.rs; `appleBandwidth` shows through unified memory).
 * Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture first; every run compares it.
 */
import assert from "node:assert/strict";
import { estimateFit, estimatePerformance, gpuBandwidth, type HardwareInfo } from "@kesher/downloads";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const GB = 1024 ** 3;

/** A hardware input; only the fields the four functions read. */
function hw(partial: Partial<HardwareInfo> & Pick<HardwareInfo, "cpu" | "ramTotal" | "gpus" | "unifiedMemory">): HardwareInfo {
  return { platform: "linux", ramFree: 0, ...partial } as HardwareInfo;
}

const nvidia = (name: string, vramTotal: number) => ({ name, vramTotal, vramFree: 0 });
const amd = (name: string, vramTotal: number) => ({ name, vramTotal, vramFree: 0, vendor: "amd" as const });
const intel = (name: string, vramTotal: number) => ({ name, vramTotal, vramFree: 0, vendor: "intel" as const });

const machines: Array<[string, HardwareInfo]> = [
  ["rtx-4090", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("NVIDIA GeForce RTX 4090", 24 * GB)] })],
  ["rtx-5090", hw({ cpu: "AMD Ryzen 9 9950X", ramTotal: 64 * GB, gpus: [nvidia("NVIDIA GeForce RTX 5090", 32 * GB)] })],
  ["rtx-3060", hw({ cpu: "Intel(R) Core(TM) i5-12400", ramTotal: 16 * GB, gpus: [nvidia("NVIDIA GeForce RTX 3060", 12 * GB)] })],
  ["unknown-nvidia", hw({ cpu: "Intel(R) Core(TM) i7-12700", ramTotal: 32 * GB, gpus: [nvidia("NVIDIA GeForce RTX 9999", 16 * GB)] })],
  ["no-gpu", hw({ cpu: "Intel(R) Core(TM) i7-12700", ramTotal: 32 * GB, gpus: [] })],
  ["small-gpu", hw({ cpu: "Intel(R) Core(TM) i7-12700", ramTotal: 32 * GB, gpus: [nvidia("NVIDIA GeForce RTX 4090", 1 * GB)] })],
  ["two-gpus", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("NVIDIA GeForce RTX 3060", 12 * GB), nvidia("NVIDIA GeForce RTX 4090", 24 * GB)] })],
  ["two-gpus-tied", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("NVIDIA GeForce RTX 3060", 12 * GB), nvidia("NVIDIA GeForce RTX 4090", 12 * GB)] })],
  ["amd-7900-xtx", hw({ cpu: "AMD Ryzen 7 7800X3D", ramTotal: 32 * GB, gpus: [amd("AMD Radeon RX 7900 XTX", 24 * GB)] })],
  ["intel-arc", hw({ cpu: "Intel(R) Core(TM) i7-13700", ramTotal: 32 * GB, gpus: [intel("Intel(R) Arc(TM) B580 Graphics", 12 * GB)] })],
  ["apple-m4-pro", hw({ cpu: "Apple M4 Pro", ramTotal: 24 * GB, gpus: [], unifiedMemory: true })],
  ["apple-m4", hw({ cpu: "Apple M4", ramTotal: 16 * GB, gpus: [], unifiedMemory: true })],
  ["apple-m1", hw({ cpu: "Apple M1", ramTotal: 16 * GB, gpus: [], unifiedMemory: true })],
  ["apple-m3-max", hw({ cpu: "Apple M3 Max", ramTotal: 64 * GB, gpus: [], unifiedMemory: true })],
  ["apple-m2-ultra", hw({ cpu: "Apple M2 Ultra", ramTotal: 64 * GB, gpus: [], unifiedMemory: true })],
  ["apple-unknown", hw({ cpu: "Apple M5", ramTotal: 16 * GB, gpus: [], unifiedMemory: true })],
  ["apple-with-gb10", hw({ cpu: "Apple M4", ramTotal: 16 * GB, gpus: [nvidia("NVIDIA GB10", 128 * GB)], unifiedMemory: true })],
  ["apple-with-spark", hw({ cpu: "Apple M4", ramTotal: 16 * GB, gpus: [nvidia("NVIDIA DGX Spark", 128 * GB)], unifiedMemory: true })],
  ["hebrew-cpu", hw({ cpu: "מחשב של רועי", ramTotal: 32 * GB, gpus: [nvidia("כרטיס גרפי RTX 4090", 24 * GB)] })],
  ["hebrew-gpu", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("כרטיס גרפי RTX 4090", 24 * GB)] })],
  ["empty-gpu-name", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("", 24 * GB)] })],
  ["lowercase-gpu", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("nvidia geforce rtx 4090", 24 * GB)] })],
  ["zero-ram", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 0, gpus: [nvidia("NVIDIA GeForce RTX 4090", 24 * GB)] })],
  ["zero-vram", hw({ cpu: "Intel(R) Core(TM) i9-13900K", ramTotal: 32 * GB, gpus: [nvidia("NVIDIA GeForce RTX 4090", 0)] })],
  ["apple-zero-ram", hw({ cpu: "Apple M4", ramTotal: 0, gpus: [], unifiedMemory: true })],
];

const sizes = [0, 1, 2.5 * GB, 9 * GB, 18.6 * GB, 80 * GB, 120 * GB, 1e15, Number.POSITIVE_INFINITY, Number.NaN, -1 * GB];
const fractions = [undefined, 1, 0.11, 0.02, 0.01, 0, -0.5, 2, Number.NaN];

/** JSON.stringify writes NaN and Infinity as `null`, so the fixture keeps them as their names. */
const encode = (n: number) => (Number.isNaN(n) || !Number.isFinite(n) ? String(n) : n);

test("estimate_performance: the cases the Rust port reads (fixture estimate_performance)", () => {
  const cases: unknown[] = [];
  for (const [name, machine] of machines) {
    cases.push({ fn: "gpuBandwidth", in: { name, hw: machine }, out: gpuBandwidth(machine) });
    for (const size of sizes) {
      cases.push({ fn: "estimateFit", in: { name, hw: machine, fileBytes: encode(size) }, out: estimateFit(size, machine) });
      // Every fraction for one everyday size; the other sizes with the default only.
      for (const activeFraction of size === 18.6 * GB ? fractions : [undefined]) {
        cases.push({
          fn: "estimatePerformance",
          in: { name, hw: machine, fileBytes: encode(size), activeFraction: activeFraction === undefined ? undefined : encode(activeFraction) },
          out: estimatePerformance(size, machine, activeFraction === undefined ? {} : { activeFraction }),
        });
      }
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("estimate_performance", cases);
  const golden = readGolden("estimate_performance") as unknown[];
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i])));
});
