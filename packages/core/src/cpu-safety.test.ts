import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateCpuSafety, pinRange } from "./cpu-safety.js";
import { plainCcdRange } from "./server/build-cpu-pool.js";

test("old 'no limit' settings move to the safe ones once; a limit someone chose stays; resume marks it done", () => {
  const old = { guard: { maxCpuPercent: 0, maxCpuTemp: 0 } as { maxCpuPercent: number; maxCpuTemp: number; resumeCpuTemp?: number }, cpuPool: { pinCcd: false as boolean | undefined } };
  assert.equal(migrateCpuSafety(old), true);
  assert.deepEqual(old.guard, { maxCpuPercent: 85, maxCpuTemp: 90, resumeCpuTemp: 80 });
  assert.equal(old.cpuPool.pinCcd, undefined, "'do not pin' (the old default) becomes automatic");
  assert.equal(migrateCpuSafety(old), false, "only once");
  old.guard.maxCpuPercent = 0;
  assert.equal(migrateCpuSafety(old), false, "a later 'no limit' is the user's choice");
  const own = { guard: { maxCpuPercent: 70, maxCpuTemp: 82 } as { maxCpuPercent: number; maxCpuTemp: number; resumeCpuTemp?: number }, cpuPool: { pinCcd: true } };
  migrateCpuSafety(own);
  assert.deepEqual(own.guard, { maxCpuPercent: 70, maxCpuTemp: 82, resumeCpuTemp: 75 }, "resume stays 7 under a lower limit");
  assert.equal(own.cpuPool.pinCcd, true);
});

test("pinning is on by default for two-CCD X3D chips, off elsewhere, and an explicit choice wins", () => {
  const plain = (m: string, phys: number) => plainCcdRange(m, phys, phys * 2);
  assert.equal(pinRange(undefined, plain("AMD Ryzen 9 9950X3D 16-Core Processor", 16)), "16-31");
  assert.equal(pinRange(undefined, plain("AMD Ryzen 9 7950X3D 16-Core Processor", 16)), "16-31");
  assert.equal(pinRange(undefined, plain("AMD Ryzen 9 9900X3D 12-Core Processor", 12)), "12-23");
  assert.equal(pinRange(undefined, plain("AMD Ryzen 9 9950X 16-Core Processor", 16)), undefined, "no X3D");
  assert.equal(pinRange(undefined, plain("AMD Ryzen 7 9800X3D 8-Core Processor", 8)), undefined, "one CCD");
  assert.equal(pinRange(undefined, plain("AMD Ryzen 9 9950X3D2 16-Core Processor", 16)), undefined, "cache on both CCDs");
  assert.equal(pinRange(false, plain("AMD Ryzen 9 9950X3D 16-Core Processor", 16)), undefined, "turned off by the user");
});
