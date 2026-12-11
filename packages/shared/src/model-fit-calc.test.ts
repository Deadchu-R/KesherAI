import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelFitCalculator, VRAM_LIMIT } from "./model-fit-calc.js";
import type { GgufMoeHeader } from "./gguf-moe.js";

const GIB = 1024 ** 3;

/** A 16.5 GB dense model, 64 layers, 40 heads of 8 KV heads, hidden 5120 (128 per head). */
const denseHeader = (over: Partial<GgufMoeHeader> = {}): GgufMoeHeader => ({
  arch: "qwen3",
  blockCount: 64,
  expertCount: 0,
  expertUsedCount: 0,
  contextLength: 131072,
  embeddingLength: 5120,
  headCount: 40,
  headCountKv: 8,
  tensorCount: 300,
  totalBytes: 16.5 * GIB,
  expertBytes: 0,
  nonExpertBytes: 16.5 * GIB,
  ...over,
});

test("dense model at 32K with q8_0 context memory: exact KV bytes and no flag", () => {
  const calc = new ModelFitCalculator(denseHeader());
  const fit = calc.fit({ vramBytes: 24 * GIB, ramBytes: 64 * GIB, ctx: 32768 });
  // 2 (K+V) * 64 layers * 8 kv heads * 128 head-dim * 32768 tokens * 34/32 bytes per value.
  assert.equal(fit.kvBytes, 4_563_402_752); // 4.25 GiB
  assert.equal(fit.vramBytes, Math.round(16.5 * GIB) + 4_563_402_752);
  assert.equal(fit.ramBytes, 0);
  assert.equal(fit.gpuWeightsBytes, Math.round(16.5 * GIB));
  assert.equal(fit.over95Vram, false);
  assert.equal(fit.fits, true);
  // 20.75 of 24 GiB — the share the card has to give.
  assert.ok(Math.abs(fit.vramUse - 20.75 / 24) < 1e-9);
});

test("q8_0 is 17/32 of f16 for the same context", () => {
  const calc = new ModelFitCalculator(denseHeader());
  const base = { vramBytes: 64 * GIB, ramBytes: 64 * GIB, ctx: 8192 };
  const f16 = calc.fit({ ...base, kv: "f16" });
  const q8 = calc.fit({ ...base, kv: "q8_0" });
  assert.equal(f16.kvBytes, 2_147_483_648); // 2 GiB at 8K: a quarter of the 8 GiB at 32K.
  assert.equal(q8.kvBytes, 1_140_850_688); // f16 * (34/32) / 2
});

test("the same model at 128K is flagged above 95% of the card", () => {
  const calc = new ModelFitCalculator(denseHeader());
  const fit = calc.fit({ vramBytes: 24 * GIB, ramBytes: 64 * GIB, ctx: 131072 });
  assert.equal(fit.kvBytes, 18_253_611_008); // 17 GiB
  assert.equal(fit.vramBytes, Math.round(16.5 * GIB) + fit.kvBytes); // 33.5 GiB > 22.8 GiB
  assert.equal(fit.over95Vram, true);
  assert.equal(fit.fits, false);
  assert.ok(fit.vramUse > VRAM_LIMIT);
});

test("flagged just above 95% of the card, not at or under it", () => {
  // 40 GiB card: 95% is exactly 38 GiB, and the header has no attention sizes, so no context memory.
  const limit = 38 * GIB;
  const atOrUnder = (totalBytes: number) =>
    new ModelFitCalculator(denseHeader({ headCount: 0, headCountKv: 0, totalBytes, nonExpertBytes: totalBytes })).fit({
      vramBytes: 40 * GIB,
      ramBytes: 128 * GIB,
      ctx: 32768,
    });
  assert.equal(atOrUnder(limit - 1).over95Vram, false);
  assert.equal(atOrUnder(limit).over95Vram, false);
  assert.equal(atOrUnder(limit + 1).over95Vram, true);
});

test("MoE: expert layers on the processor move weights from the card to RAM", () => {
  const moe = denseHeader({
    arch: "deepseek2",
    blockCount: 48,
    expertCount: 8,
    expertUsedCount: 4,
    totalBytes: 72 * GIB,
    expertBytes: 60 * GIB,
    nonExpertBytes: 12 * GIB,
  });
  const calc = new ModelFitCalculator(moe);
  const allOnGpu = calc.fit({ vramBytes: 96 * GIB, ramBytes: 128 * GIB, ctx: 8192 });
  assert.equal(allOnGpu.gpuWeightsBytes, 72 * GIB);
  assert.equal(allOnGpu.ramWeightsBytes, 0);

  const split = calc.fit({ vramBytes: 96 * GIB, ramBytes: 128 * GIB, ctx: 8192, cpuMoeLayers: 24 });
  // Half the 48 layers' experts (1.25 GiB each) sit in RAM; attention and embeddings stay on the card.
  assert.equal(split.ramWeightsBytes, 30 * GIB);
  assert.equal(split.gpuWeightsBytes, 42 * GIB);
  assert.equal(split.vramBytes, split.gpuWeightsBytes + split.kvBytes);
  assert.equal(split.ramBytes, 30 * GIB);
  assert.equal(split.over95Vram, false);
  assert.equal(split.fits, true);

  const tooMuchForRam = calc.fit({ vramBytes: 96 * GIB, ramBytes: 24 * GIB, ctx: 8192, cpuMoeLayers: 48 });
  assert.equal(tooMuchForRam.ramBytes, 60 * GIB);
  assert.equal(tooMuchForRam.over95Vram, false);
  assert.equal(tooMuchForRam.fits, false); // 60 GB of experts in 24 GB of RAM
});

test("dense model by GPU layers: half the layers means half the weights on the card", () => {
  const calc = new ModelFitCalculator(denseHeader());
  const fit = calc.fit({ vramBytes: 8 * GIB, ramBytes: 64 * GIB, ctx: 4096, gpuLayers: 32 });
  assert.equal(fit.gpuWeightsBytes, Math.round(16.5 * GIB / 2));
  assert.equal(fit.ramWeightsBytes, Math.round(16.5 * GIB) - fit.gpuWeightsBytes);
});

test("the vision projector counts on the card only when the model sees pictures", () => {
  const calc = new ModelFitCalculator(denseHeader(), { mmprojBytes: Math.round(1.16 * GIB) });
  const on = calc.fit({ vramBytes: 24 * GIB, ramBytes: 64 * GIB, ctx: 8192 });
  assert.equal(on.visionBytes, Math.round(1.16 * GIB));
  const off = calc.fit({ vramBytes: 24 * GIB, ramBytes: 64 * GIB, ctx: 8192, vision: false });
  assert.equal(off.visionBytes, 0);
  assert.equal(on.vramBytes - off.vramBytes, Math.round(1.16 * GIB));
});

test("fitsAt measures every context and flags each configuration", () => {
  const calc = new ModelFitCalculator(denseHeader());
  const all = calc.fitsAt([8192, 32768, 131072], { vramBytes: 24 * GIB, ramBytes: 64 * GIB });
  assert.deepEqual(
    all.map((f) => [f.ctx, f.over95Vram]),
    [
      [8192, false],
      [32768, false],
      [131072, true],
    ],
  );
});

test("with no card everything lives in RAM and the card need is zero", () => {
  const calc = new ModelFitCalculator(denseHeader());
  const fit = calc.fit({ vramBytes: 0, ramBytes: 64 * GIB, ctx: 8192 });
  assert.equal(fit.vramBytes, 0);
  assert.equal(fit.gpuWeightsBytes, 0);
  assert.equal(fit.ramBytes, Math.round(16.5 * GIB) + fit.kvBytes);
  assert.equal(fit.over95Vram, false);
  assert.equal(fit.vramUse, 0);
  assert.equal(fit.fits, true);
});
