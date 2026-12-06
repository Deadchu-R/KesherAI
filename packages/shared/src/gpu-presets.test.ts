import { test } from "node:test";
import assert from "node:assert/strict";
import { applyGpuPreset, presetChangedFields, rtx3090Preset } from "./gpu-presets.js";
import { checkLoadSettings, loadSettingsArgs } from "./model-args.js";

test("the 3090 preset sets flash, 8-bit memory, batches and cores minus two", () => {
  const p = rtx3090Preset(16);
  assert.equal(p.settings.flash, "on");
  assert.equal(p.settings.kv, "q8_0");
  assert.deepEqual(p.settings.extra, ["-b", "2048", "-ub", "512", "-t", "14"]);
  assert.equal(checkLoadSettings(p.settings), undefined);
});

test("no thread count when the cores are unknown, and never below one", () => {
  assert.deepEqual(rtx3090Preset().settings.extra, ["-b", "2048", "-ub", "512"]);
  assert.deepEqual(rtx3090Preset(2).settings.extra?.slice(-2), ["-t", "1"]);
});

test("applying replaces the same argument under any spelling and keeps the rest", () => {
  const out = applyGpuPreset({ ctx: 8192, kv: "f16", extra: ["--batch-size", "512", "--temp", "0.7", "--mlock"] }, rtx3090Preset(8));
  assert.equal(out.ctx, 8192);
  assert.equal(out.kv, "q8_0");
  assert.equal(out.flash, "on");
  assert.deepEqual(out.extra, ["--temp", "0.7", "--mlock", "-b", "2048", "-ub", "512", "-t", "6"]);
  assert.equal(checkLoadSettings(out), undefined);
  assert.ok(loadSettingsArgs(out).includes("-ub"));
});

test("applying twice gives the same result", () => {
  const once = applyGpuPreset({}, rtx3090Preset(8));
  assert.deepEqual(applyGpuPreset(once, rtx3090Preset(8)), once);
});

test("the changed fields carry the preset mark, unchanged ones do not", () => {
  const before = { flash: "on" as const, kv: "f16" as const };
  assert.deepEqual(presetChangedFields(before, applyGpuPreset(before, rtx3090Preset(8))), ["kv", "extra"]);
  const done = applyGpuPreset({}, rtx3090Preset(8));
  assert.deepEqual(presetChangedFields(done, applyGpuPreset(done, rtx3090Preset(8))), []);
});
