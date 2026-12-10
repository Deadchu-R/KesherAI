import { describe, test } from "node:test";
import * as assert from "node:assert/strict";
import { applyGpuPreset, presetChangedFields, rtx3090Preset, type ModelLoadSettings } from "./gpu-presets.js";

describe("rtx3090Preset", () => {
  test("returns flash on, kv q8_0, batch 2048 and ubatch 512", () => {
    const p = rtx3090Preset();
    assert.equal(p.id, "rtx3090");
    assert.equal(p.settings.flash, "on");
    assert.equal(p.settings.kv, "q8_0");
    assert.deepEqual(p.settings.extra?.slice(0, 4), ["-b", "2048", "-ub", "512"]);
  });

  test("sets threads to physical cores minus two when known", () => {
    const p = rtx3090Preset(12);
    assert.ok(p.settings.extra);
    const tIdx = p.settings.extra.indexOf("-t");
    assert.notEqual(tIdx, -1);
    assert.equal(p.settings.extra[tIdx + 1], "10");
  });

  test("omits threads when cores are unknown or not finite", () => {
    const noCores = rtx3090Preset(undefined);
    assert.ok(!noCores.settings.extra?.includes("-t"));
    const nan = rtx3090Preset(Number.NaN);
    assert.ok(!nan.settings.extra?.includes("-t"));
  });

  test("clamps threads to at least one", () => {
    const p = rtx3090Preset(1);
    const tIdx = p.settings.extra!.indexOf("-t");
    assert.equal(p.settings.extra![tIdx + 1], "1");
  });
});

describe("applyGpuPreset", () => {
  test("merges preset over current settings without losing ctx or cpuMoe", () => {
    const current: ModelLoadSettings = { ctx: 8192, cpuMoe: 4, kv: "f16", flash: "off" };
    const next = applyGpuPreset(current, rtx3090Preset(8));
    assert.equal(next.ctx, 8192);
    assert.equal(next.cpuMoe, 4);
    assert.equal(next.flash, "on");
    assert.equal(next.kv, "q8_0");
    assert.ok(next.extra?.includes("-b"));
  });

  test("replaces existing batch, ubatch and thread arguments", () => {
    const current: ModelLoadSettings = { extra: ["-b", "512", "-ub", "256", "-t", "4", "--temp", "0.7"] };
    const next = applyGpuPreset(current, rtx3090Preset(10));
    assert.deepEqual(next.extra, ["--temp", "0.7", "-b", "2048", "-ub", "512", "-t", "8"]);
  });

  test("keeps model's other extra arguments", () => {
    const current: ModelLoadSettings = { extra: ["--top-k", "20"] };
    const next = applyGpuPreset(current, rtx3090Preset());
    assert.deepEqual(next.extra, ["--top-k", "20", "-b", "2048", "-ub", "512"]);
  });
});

describe("presetChangedFields", () => {
  test("reports changed fields only", () => {
    const before: ModelLoadSettings = { flash: "off", kv: "f16" };
    const after = applyGpuPreset(before, rtx3090Preset());
    const changed = presetChangedFields(before, after);
    assert.ok(changed.includes("flash"));
    assert.ok(changed.includes("kv"));
    assert.ok(changed.includes("extra"));
  });

  test("returns empty when nothing changed", () => {
    const s: ModelLoadSettings = { flash: "on", kv: "q8_0", extra: ["-b", "2048", "-ub", "512"] };
    const changed = presetChangedFields(s, { ...s });
    assert.equal(changed.length, 0);
  });
});