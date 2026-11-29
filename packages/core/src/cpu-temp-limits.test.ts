import { test } from "node:test";
import assert from "node:assert/strict";
import { cpuTempLimits } from "./cpu-temp-limits.js";
import { GpuGuard, GUARD_DEFAULTS, cpuStage, systemHold, withAutoCpuTemp, type GuardConfig } from "./gpu-guard.js";

const pick = (name: string) => {
  const l = cpuTempLimits(name);
  return [l.tjmax, l.slowAt, l.stopAt, l.resumeAt, l.source];
};

test("known desktop processors: stop 10 under Tjmax, slow 15 under, resume 20 under", () => {
  assert.deepEqual(pick("AMD Ryzen 9 9950X3D 16-Core Processor"), [95, 80, 84, 75, "table"]);
  assert.deepEqual(pick("AMD Ryzen 9 7950X3D 16-Core Processor"), [89, 74, 78, 69, "table"]);
  assert.deepEqual(pick("AMD Ryzen 7 9700X 8-Core Processor"), [95, 80, 84, 75, "table"]);
  assert.deepEqual(pick("AMD Ryzen 7 5800X3D 8-Core Processor"), [90, 75, 79, 70, "table"]);
  assert.deepEqual(pick("Intel(R) Core(TM) i9-14900K"), [100, 85, 89, 80, "table"]);
  assert.deepEqual(pick("Intel(R) Core(TM) Ultra 9 285K"), [100, 85, 89, 80, "table"]);
});

test("laptops and unknown processors get the conservative default", () => {
  const dflt = [undefined, 80, 84, 75, "default"];
  assert.deepEqual(pick("AMD Ryzen AI 9 HX 370 w/ Radeon 890M"), dflt);
  assert.deepEqual(pick("AMD Ryzen 9 7945HX3D 16-Core Processor"), dflt);
  assert.deepEqual(pick("Intel(R) Core(TM) i7-13700H"), dflt);
  assert.deepEqual(pick("Intel(R) Core(TM) Ultra 7 155H"), dflt);
  assert.deepEqual(pick("Some Future CPU"), dflt);
  assert.deepEqual(pick(""), dflt);
});

test("auto uses the spec's limits and slow point; manual keeps the numbers", () => {
  const read = { ramUsed: 0, ramTotal: 1, cpu: 10 };
  const manual: GuardConfig = { ...GUARD_DEFAULTS, maxCpuPercent: 0, maxCpuTemp: 90, resumeCpuTemp: 80 };
  const lim = cpuTempLimits("AMD Ryzen 9 9950X3D 16-Core Processor");
  const auto = withAutoCpuTemp({ ...manual, cpuTempAuto: true }, lim);
  assert.deepEqual([auto.maxCpuTemp, auto.resumeCpuTemp, auto.slowCpuTemp], [84, 75, 80]);
  assert.equal(withAutoCpuTemp(manual, lim), manual, "auto off: untouched");
  // 82 °C: manual is still ok, automatic is already slowing; 84 stops (manual stops at 90).
  assert.equal(cpuStage({ ...read, cpuTemp: 82 }, manual), "ok");
  assert.equal(cpuStage({ ...read, cpuTemp: 82 }, auto), "slow");
  assert.equal(cpuStage({ ...read, cpuTemp: 84 }, auto), "hold");
  assert.equal(cpuStage({ ...read, cpuTemp: 79 }, auto, "hold"), "hold");
  assert.equal(cpuStage({ ...read, cpuTemp: 74 }, auto, "hold"), "ok");
  assert.ok(systemHold({ ...read, cpuTemp: 86 }, auto));
  assert.equal(systemHold({ ...read, cpuTemp: 86 }, manual), undefined);
});

test("the guard applies the automatic limits for its own processor", async () => {
  let temp = 82;
  const mk = (auto: boolean) => new GpuGuard(() => ({ ...GUARD_DEFAULTS, maxCpuPercent: 0, cpuTempAuto: auto }), async () => { throw new Error("no card"); }, () => undefined, Object.assign(async () => temp, { cheap: true }), undefined, "Intel(R) Core(TM) i9-14900K");
  const g = mk(true);
  assert.deepEqual([g.status().cpuLimits.stopAt, g.status().cpuLimits.source], [89, "table"]);
  await g.check();
  assert.equal(g.status().cpuStage, "ok", "82 °C is under slow 85 for Intel desktop");
  temp = 86;
  await g.check();
  assert.equal(g.status().cpuStage, "slow");
  temp = 91;
  await g.check();
  assert.equal(g.status().cpuStage, "hold");
  const m = mk(false);
  temp = 86;
  await m.check();
  assert.equal(m.status().cpuStage, "slow", "manual: slow 5 under the saved 90");
});
