import { test } from "node:test";
import assert from "node:assert/strict";
import { clampForWddm, detectSharedSpill, type VramRunPlan } from "./wddm-vram-clamp.js";

const plan: VramRunPlan = {
  weightsMiB: 18000,
  kvMiBPerKToken: 160,
  overheadMiB: 1000,
  totalLayers: 60,
  gpuLayers: 60,
  ctx: 32768,
};

test("fits on a free 3090: no change", () => {
  const r = clampForWddm({ ...plan, ctx: 8192 }, { totalMiB: 24576, freeMiB: 23000 });
  assert.equal(r.spills, false);
  assert.equal(r.ctx, 8192);
  assert.equal(r.gpuLayers, 60);
});

test("low free VRAM: context is clamped first, result fits", () => {
  const v = { totalMiB: 24576, freeMiB: 21000 };
  assert.equal(detectSharedSpill(plan, v), true);
  const r = clampForWddm(plan, v);
  assert.ok(r.ctx < 32768);
  assert.equal(r.gpuLayers, 60);
  assert.ok(r.neededMiB <= v.freeMiB - 512);
});

test("very low VRAM: layers are reduced too", () => {
  const v = { totalMiB: 24576, freeMiB: 12000 };
  const r = clampForWddm(plan, v);
  assert.equal(r.ctx, 2048);
  assert.ok(r.gpuLayers < 60);
  assert.ok(r.neededMiB <= v.freeMiB - 512);
});

test("shared memory already in use counts as spill", () => {
  const r = clampForWddm({ ...plan, ctx: 2048 }, { totalMiB: 24576, freeMiB: 23000, sharedUsedMiB: 800 });
  assert.equal(r.spills, true);
});
