import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, open, stat, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeFractionFrom, mtpLayers, readGgufHeader } from "./gguf.js";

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

test("a big tokenizer is read quickly, and reading can stop before it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gguf-"));
  const big = join(dir, "big.gguf");
  const tokens = Array.from({ length: 150_000 }, (_, i) => `tok${i}`);
  await writeFile(big, gguf([["general.architecture", "str", "qwen3moe"], ["qwen3moe.expert_count", "u32", 128], ["tokenizer.ggml.tokens", "strs", tokens], ["qwen3moe.after", "u32", 7]]));
  // "Quickly" is a few big disk reads, not one per value (150,000 strings): counted, so the machine's load cannot matter.
  const probe = await open(big, "r");
  const handles = Object.getPrototypeOf(probe) as FileHandle;
  await probe.close();
  const reads = t.mock.method(handles, "read");
  const h = await readGgufHeader(big);
  assert.equal(h?.get("qwen3moe.after"), 7, "values after the tokenizer are read right");
  const most = Math.ceil((await stat(big)).size / (1024 * 1024)) + 1;
  assert.ok(reads.mock.callCount() >= 1 && reads.mock.callCount() <= most, `${reads.mock.callCount()} disk reads, at most ${most}`);
  reads.mock.resetCalls();
  const early = await readGgufHeader(big, 4 * 1024 ** 2, (k) => k.startsWith("tokenizer."));
  assert.equal(early?.get("qwen3moe.expert_count"), 128);
  assert.equal(early?.has("qwen3moe.after"), false);
  assert.equal(reads.mock.callCount(), 1, "stopping before the tokenizer reads only the first piece");
});
