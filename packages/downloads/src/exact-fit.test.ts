import assert from "node:assert/strict";
import { test } from "node:test";
import { exactVramFit, ggufKvShape, kvCacheExactBytes, type GgufKvShape } from "./fit.js";
import { detectHardware, nvmlGpus } from "./hardware.js";

const GB = 1024 ** 3;

/** A chat model's shape as the header gives it: Qwen3-like, 64 blocks, 8/4 heads, 128 per head. */
const SHAPE: GgufKvShape = { layers: 64, kvHeads: 4, keyLength: 128, valueLength: 128 };

test("ggufKvShape: the KV cache shape out of a header, in numbers and bigints", () => {
  const header = new Map<string, unknown>([
    ["general.architecture", "qwen3"],
    ["qwen3.block_count", 64],
    ["qwen3.attention.head_count", BigInt(8)],
    ["qwen3.attention.key_value_head_count", 4],
    ["qwen3.attention.key_length", 128],
    ["qwen3.attention.value_length", 128],
  ]);
  assert.deepEqual(ggufKvShape(header), SHAPE);
  // No key/value heads written (MHA): the KV heads are all the heads.
  assert.deepEqual(ggufKvShape(new Map([...header, ["qwen3.attention.key_value_head_count", undefined]]))!.kvHeads, 8);
  // Not a chat model's header: no shape.
  assert.equal(ggufKvShape(new Map([["general.architecture", "clip"]])), undefined);
  assert.equal(ggufKvShape(new Map()), undefined);
});

test("kvCacheExactBytes: exact Q8_0 KV cache for the context", () => {
  // 64 blocks × 4 kv heads × (128 key + 128 value) × 8192 tokens × 8.5 bits.
  const tokens = 8192;
  assert.equal(kvCacheExactBytes(SHAPE, tokens), Math.ceil(64 * 4 * 256 * (8.5 / 8) * tokens));
  assert.equal(kvCacheExactBytes(SHAPE, tokens), 570_425_344, "≈ 544 MiB at q8_0 for a 30B-class model");
  assert.equal(kvCacheExactBytes(SHAPE, tokens, "f16"), 64 * 4 * 256 * 2 * tokens, "f16 doubles it");
  assert.ok(kvCacheExactBytes(SHAPE, tokens, "q4_0") < kvCacheExactBytes(SHAPE, tokens), "q4_0 is smallest");
});

test("exactVramFit: weights + Q8_0 KV + mmproj against NVML's free VRAM, minus the desktop reserve", () => {
  const shape = SHAPE;
  const weights = 15 * GB;
  const mmproj = 1.16 * GB;
  const kv = kvCacheExactBytes(shape, 8192, "q8_0");
  // 24 GB card with 1.5 GB reserved for the desktop: everything (≈17.2 GB) is on the card.
  const on = exactVramFit(weights, 24 * GB, { shape, mmprojBytes: mmproj, ram: 64 * GB });
  assert.equal(on.fit, "gpu");
  assert.equal(on.kvBytes, kv, "the KV cache is the header's own numbers");
  assert.equal(on.exact, true);
  assert.equal(on.needBytes, weights + mmproj + kv + 0.5 * GB, "weights + mmproj + KV + compute buffer");
  assert.equal(on.usableBytes, 22.5 * GB, "1.5 GB kept free for the compositor");
  // A 12 GB card cannot hold it, but system memory carries the rest of the layers.
  assert.equal(exactVramFit(weights, 12 * GB, { shape, mmprojBytes: mmproj, ram: 64 * GB }).fit, "partial");
  // No room anywhere: 8 GB card and too little RAM to spill into.
  assert.equal(exactVramFit(weights, 8 * GB, { shape, mmprojBytes: mmproj, ram: 16 * GB }).fit, "too-big");
  // Unknown size (a file that is not there yet).
  assert.equal(exactVramFit(0, 24 * GB, { shape }).fit, "unknown");
  // Without a header the cache falls back to an estimate, but the mark still answers.
  const est = exactVramFit(weights, 24 * GB, { ram: 64 * GB });
  assert.equal(est.exact, false);
  assert.equal(est.fit, "gpu");
});

test("NVML: cards are reported with free and total VRAM, without throwing", async () => {
  const gpus = await nvmlGpus();
  assert.ok(Array.isArray(gpus), "always an array, even with no NVIDIA driver");
  for (const g of gpus) {
    assert.equal(g.vendor, "nvidia");
    assert.ok(g.vramTotal > 0 && g.vramFree >= 0 && g.vramFree <= g.vramTotal, `${g.name}: free within total`);
  }
  const hw = await detectHardware();
  assert.ok(hw.ramTotal > 0, "system RAM is always known");
  if (gpus.length) assert.equal(hw.gpus[0]!.vramFree, gpus[0]!.vramFree, "detectHardware prefers the NVML numbers");
});
