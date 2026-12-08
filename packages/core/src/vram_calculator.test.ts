import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { q8KvCacheBytes, vramFit, vramFitOfFile, type VramGpu } from "./vram_calculator.js";

const GB = 1024 ** 3;
const RTX3090: VramGpu = { name: "NVIDIA GeForce RTX 3090", vramTotal: 24 * GB, vramUsed: 2 * GB };

test("the exact formula: gguf + (ctx * layers * hidden * 2 * 8 / 8) + mmproj", () => {
  // 27B Q4_K_M: 17 GiB weights, 64 layers, hidden 5120, 64K context, no projector.
  const f = vramFit({ ggufBytes: 17 * GB, contextTokens: 65536, numLayers: 64, hiddenDim: 5120 }, RTX3090);
  assert.equal(f.kvCacheBytes, 65536 * 64 * 5120); // 2 * 8 / 8 = 1 byte per element
  assert.equal(f.kvCacheBytes, q8KvCacheBytes(65536, 64, 5120));
  assert.equal(f.totalVramNeeded, 17 * GB + 65536 * 64 * 5120 + 0);
  assert.equal(f.mmprojBytes, 0);
  assert.equal(f.fitsTotal, false); // 17 + ~21.5 GiB > 24 GiB
  assert.equal(f.fitsFree, false); // 22 GiB free
});

test("a vision model adds the mmproj and fits when there is room", () => {
  // 8B Q4_K_M: 4.9 GiB weights, 32 layers, hidden 4096, 32K context, 1.1 GiB mmproj on 12 GB.
  const f = vramFit({ ggufBytes: 4.9 * GB, contextTokens: 32768, numLayers: 32, hiddenDim: 4096, mmprojBytes: 1.1 * GB }, { name: "RTX 4060", vramTotal: 12 * GB, vramUsed: 1 * GB });
  const kv = 32768 * 32 * 4096;
  assert.equal(f.totalVramNeeded, 4.9 * GB + kv + 1.1 * GB);
  assert.equal(f.fitsTotal, true);
  assert.equal(f.fitsFree, true); // 11 GiB free
});

test("no card: nothing fits, free is undefined", () => {
  const f = vramFit({ ggufBytes: GB, contextTokens: 1024, numLayers: 1, hiddenDim: 1 });
  assert.equal(f.fitsTotal, false);
  assert.equal(f.fitsFree, undefined);
  assert.equal(f.vramTotal, undefined);
});

/** Writes a tiny GGUF header with the keys the calculator reads. */
async function writeGguf(dir: string, blockCount: number, embeddingLength: number): Promise<string> {
  const kv = (key: string, type: number, value: number) => {
    const k = Buffer.from(key, "utf8");
    const head = Buffer.alloc(13);
    head.writeBigUInt64LE(BigInt(k.length), 0);
    head.writeUInt32LE(type, 8);
    const v = Buffer.alloc(4);
    v.writeUInt32LE(value, 0);
    return Buffer.concat([head, k, v]);
  };
  const head = Buffer.alloc(24);
  head.write("GGUF", 0, "ascii");
  head.writeUInt32LE(3, 4); // version
  head.writeBigUInt64LE(0n, 8); // tensor count
  head.writeBigUInt64LE(3n, 16); // key/value count
  const path = join(dir, "model.gguf");
  await writeFile(path, Buffer.concat([head, kv("general.architecture", 8, 0), kv("llama.block_count", 8, blockCount), kv("llama.embedding_length", 8, embeddingLength)]));
  return path;
}

test("vramFitOfFile reads layers and hidden from the GGUF header and the sizes from disk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vram-"));
  const gguf = await writeGguf(dir, 40, 4096);
  const mmproj = join(dir, "mmproj-f16.gguf");
  await writeFile(mmproj, Buffer.alloc(1.1 * GB > 1024 ** 2 ? 1024 ** 2 : 100, 7)); // small stand-in; size read from disk
  const mmprojBytes = (await import("node:fs/promises")).stat(mmproj).then((s) => s.size);
  const f = await vramFitOfFile(gguf, 8192, mmproj, RTX3090);
  assert.ok(f);
  assert.equal(f!.kvCacheBytes, 8192 * 40 * 4096);
  assert.equal(f!.mmprojBytes, await mmprojBytes);
  assert.equal(f!.totalVramNeeded, f!.ggufBytes + 8192 * 40 * 4096 + f!.mmprojBytes);
});

test("vramFitOfFile returns undefined for a file that is not GGUF", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vram-"));
  const notGguf = join(dir, "x.bin");
  await writeFile(notGguf, Buffer.from("not a gguf at all"));
  assert.equal(await vramFitOfFile(notGguf, 1024, undefined), undefined);
});
