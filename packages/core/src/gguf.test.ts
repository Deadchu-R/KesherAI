import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeFractionFrom, mtpLayers, modelInfoFrom, planGgufLoad, readGgufHeader } from "./gguf.js";

/** A tiny GGUF header: a string, an array of strings (skipped), a u32. */
function gguf(kv: Array<[string, "str" | "u32" | "strs", unknown]>): Buffer {
  const parts: Buffer[] = [Buffer.from("GGUF", "latin1")];
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  parts.push(u32(3), u64(0), u64(kv.length));
  for (const [k, t, v] of kv) {
    parts.push(str(k));
    if (t === "str") parts.push(u32(8), str(v as string));
    if (t === "u32") parts.push(u32(4), u32(v as number));
    if (t === "strs") parts.push(u32(9), u32(8), u64((v as string[]).length), Buffer.concat((v as string[]).map(str)));
  }
  return Buffer.concat(parts);
}

test("reads a GGUF header and finds the MTP layers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gguf-"));
  const a = join(dir, "a.gguf");
  await writeFile(a, gguf([["general.architecture", "str", "qwen35"], ["tokenizer.ggml.tokens", "strs", ["a", "bb", "ccc"]], ["qwen35.nextn_predict_layers", "u32", 1]]));
  const h = await readGgufHeader(a);
  assert.equal(h?.get("general.architecture"), "qwen35");
  assert.equal(await mtpLayers(a), 1);
  const b = join(dir, "b.gguf");
  await writeFile(b, gguf([["general.architecture", "str", "llama"]]));
  assert.equal(await mtpLayers(b), 0);
  const c = join(dir, "c.gguf");
  await writeFile(c, "not a model");
  assert.equal(await readGgufHeader(c), undefined);
});

test("MTP: on for a model with an MTP head, with the chosen guesses ahead; 0 turns it off; own --spec args win", async () => {
  const { LlamaEngine } = await import("./llamacpp.js");
  const dir = await mkdtemp(join(tmpdir(), "gguf-"));
  const a = join(dir, "Qwen3.8-27B.gguf");
  await writeFile(a, gguf([["qwen35.nextn_predict_layers", "u32", 1]]));
  assert.deepEqual(await LlamaEngine.mtpArgs(a, [], "b12110"), ["--spec-type", "draft-mtp", "--spec-draft-n-max", "2"], "2 unless set (measured on the PC)");
  assert.deepEqual(await LlamaEngine.mtpArgs(a, [], "b12110", 4), ["--spec-type", "draft-mtp", "--spec-draft-n-max", "4"]);
  assert.deepEqual(await LlamaEngine.mtpArgs(a, [], "b12110", 0), []);
  assert.deepEqual(await LlamaEngine.mtpArgs(a, ["--spec-type", "ngram"], "b12110", 2), []);
  assert.deepEqual(await LlamaEngine.mtpArgs(a, [], "b11000", 2), [], "older engines have no MTP");
});

test("mixture-of-experts: the share read per token comes from the expert counts", () => {
  // Qwen3 30B-A3B: 128 experts, 8 used.
  assert.equal(activeFractionFrom(new Map([["qwen3moe.expert_count", 128], ["qwen3moe.expert_used_count", 8]])), 0.1125);
  // Qwen3-Coder-Next: 512 experts, 10 used: a few percent of the file.
  const next = activeFractionFrom(new Map([["qwen3next.expert_count", 512], ["qwen3next.expert_used_count", 10]]))!;
  assert.ok(next > 0.05 && next < 0.1);
  // Dense models: none.
  assert.equal(activeFractionFrom(new Map([["llama.block_count", 32]])), undefined);
  assert.equal(activeFractionFrom(new Map([["x.expert_count", 8], ["x.expert_used_count", 8]])), undefined);
});

test("a big tokenizer is read quickly, and reading can stop before it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gguf-"));
  const big = join(dir, "big.gguf");
  const tokens = Array.from({ length: 150_000 }, (_, i) => `tok${i}`);
  await writeFile(big, gguf([["general.architecture", "str", "qwen3moe"], ["qwen3moe.expert_count", "u32", 128], ["tokenizer.ggml.tokens", "strs", tokens], ["qwen3moe.after", "u32", 7]]));
  const t0 = Date.now();
  const h = await readGgufHeader(big);
  assert.equal(h?.get("qwen3moe.after"), 7, "values after the tokenizer are read right");
  assert.ok(Date.now() - t0 < 3000, `read in ${Date.now() - t0} ms`);
  const early = await readGgufHeader(big, 4 * 1024 ** 2, (k) => k.startsWith("tokenizer."));
  assert.equal(early?.get("qwen3moe.expert_count"), 128);
  assert.equal(early?.has("qwen3moe.after"), false);
});

test("pre-flight: dense model clamps context when KV would exceed free VRAM", () => {
  // Llama-style 8B: 32 layers, 32 heads, head_dim 128 → 524 KB/token at f16.
  const header = new Map<string, number | string>([
    ["general.architecture", "llama"],
    ["llama.block_count", 32],
    ["llama.attention.head_count", 32],
    ["llama.attention.head_count_kv", 32],
    ["llama.embedding_length", 4096],
    ["general.parameter_count", 8_000_000_000],
  ]);
  const info = modelInfoFrom(header);
  assert.equal(info.kvBytesPerToken, 2 * 128 * 32 * 32 * 2);
  assert.equal(info.mmproj, false);
  const GB = 1024 ** 3;
  const plan = planGgufLoad(header, { freeVramBytes: 6 * GB, weightBytes: 4.5 * GB, contextTokens: 16_384 });
  assert.ok(plan.contextClamped, "context must shrink to fit 6 GB with a 4.5 GB model");
  assert.ok(plan.fits);
  assert.ok(plan.contextTokens < 16_384);
  const noLimit = planGgufLoad(header, { weightBytes: 4.5 * GB, contextTokens: 16_384 });
  assert.equal(noLimit.contextTokens, 16_384);
  assert.equal(noLimit.contextClamped, false);
});

test("pre-flight: MoE uses active parameters and still fits when only a fraction is hot", () => {
 // Qwen3-MoE style: 128 experts, 8 used, ~30B total params.
 const header = new Map<string, number | string>([
 ["general.architecture", "qwen3moe"],
 ["qwen3moe.block_count", 48],
 ["qwen3moe.attention.head_count", 32],
 ["qwen3moe.attention.head_count_kv", 8],
 ["qwen3moe.embedding_length", 4096],
 ["qwen3moe.expert_count", 128],
 ["qwen3moe.expert_used_count", 8],
 ["general.parameter_count", 30_000_000_000],
 ]);
 const info = modelInfoFrom(header);
 assert.ok(info.activeParams && info.activeParams < 30_000_000_000);
 const GB = 1024 ** 3;
 // With 24 GB free, 60% of 17 GB weights (10.2 GB) + KV for 8K tokens + buffers fits comfortably.
 const plan = planGgufLoad(header, { freeVramBytes: 24 * GB, weightBytes: 17 * GB, contextTokens: 8192, gpuShare: 0.6 });
 assert.ok(plan.fits, "60% of weights + KV should fit in 24 GB");
 assert.equal(plan.contextClamped, false);
 // With 12 GB free and 6 GB weights at 80% GPU share (4.8 GB), there is room for weights + buffer but not full KV at 64K.
   const tight = planGgufLoad(header, { freeVramBytes: 12 * GB, weightBytes: 6 * GB, contextTokens: 65_536, gpuShare: 0.8 });
   assert.ok(tight.contextClamped, "12 GB is not enough for 4.8 GB weights + full 64K KV");
   assert.ok(tight.fits, "clamped context makes it fit");
});

test("pre-flight: mmproj is flagged and planned without KV", () => {
  const header = new Map<string, number | string>([
    ["general.architecture", "clip"],
    ["general.name", "mmproj-Qwen3-VL"],
    ["clip.block_count", 12],
    ["clip.attention.head_count", 12],
    ["clip.embedding_length", 768],
  ]);
  const info = modelInfoFrom(header);
  assert.equal(info.mmproj, true);
  const plan = planGgufLoad(header, { freeVramBytes: 2 * 1024 ** 3, weightBytes: 600 * 1024 ** 2, contextTokens: 4096 });
  assert.ok(plan.fits);
  assert.equal(plan.contextClamped, false, "mmproj does not grow with context tokens");
});
