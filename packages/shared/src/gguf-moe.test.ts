import assert from "node:assert/strict";
import test from "node:test";
import { isMoeHeader, readGgufMoeHeader } from "./gguf-moe.js";

/** Builds a small GGUF header in memory: metadata and tensor list only (a synthetic file, no weights). */
export function buildGguf(opts: { arch?: string; blocks: number; experts: number; used: number; expertTensorBytes: number; otherTensorBytes: number; withTokens?: boolean }): { buf: Buffer; size: number } {
  const parts: Buffer[] = [];
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  const arch = opts.arch ?? "testmoe";
  const kvs: Buffer[] = [];
  kvs.push(Buffer.concat([str("general.architecture"), u32(8), str(arch)]));
  const n = (k: string, v: number) => kvs.push(Buffer.concat([str(`${arch}.${k}`), u32(4), u32(v)]));
  n("block_count", opts.blocks); n("expert_count", opts.experts); n("expert_used_count", opts.used);
  n("context_length", 32768); n("embedding_length", 2048); n("attention.head_count", 16); n("attention.head_count_kv", 4);
  if (opts.withTokens) kvs.push(Buffer.concat([str("tokenizer.ggml.tokens"), u32(9), u32(8), u64(2), str("a"), str("bb")]));
  kvs.push(Buffer.concat([str("tokenizer.ggml.scores"), u32(9), u32(6), u64(2), Buffer.alloc(8)]));
  const tensors = [
    { name: "token_embd.weight", offset: 0, size: opts.otherTensorBytes },
    { name: "blk.0.ffn_gate_exps.weight", offset: opts.otherTensorBytes, size: opts.expertTensorBytes },
  ];
  const info = tensors.map((t) => Buffer.concat([str(t.name), u32(2), u64(8), u64(8), u32(0), u64(t.offset)]));
  parts.push(Buffer.from("GGUF"), u32(3), u64(tensors.length), u64(kvs.length), ...kvs, ...info);
  const head = Buffer.concat(parts);
  const dataStart = Math.ceil(head.length / 32) * 32;
  return { buf: head, size: dataStart + opts.otherTensorBytes + opts.expertTensorBytes };
}

const base = { blocks: 40, experts: 128, used: 8, expertTensorBytes: 9000, otherTensorBytes: 1000 };

test("reads experts, used experts, layers and sizes from the header", () => {
  const { buf, size } = buildGguf({ ...base, withTokens: true });
  const r = readGgufMoeHeader(buf, size);
  assert.ok(r.ok);
  const h = r.header;
  assert.equal(h.arch, "testmoe");
  assert.equal(h.expertCount, 128);
  assert.equal(h.expertUsedCount, 8);
  assert.equal(h.blockCount, 40);
  assert.equal(h.headCountKv, 4);
  assert.equal(h.expertBytes, 9000);
  assert.equal(h.nonExpertBytes, 1000);
  assert.equal(h.totalBytes, 10000);
  assert.ok(isMoeHeader(h));
});

test("without the file size the last tensor is not counted", () => {
  const { buf } = buildGguf(base);
  const r = readGgufMoeHeader(buf);
  assert.ok(r.ok);
  assert.equal(r.header.nonExpertBytes, 1000);
  assert.equal(r.header.expertBytes, 0);
});

test("a dense model has no experts", () => {
  const { buf, size } = buildGguf({ ...base, experts: 0, used: 0 });
  const r = readGgufMoeHeader(buf, size);
  assert.ok(r.ok);
  assert.equal(isMoeHeader(r.header), false);
});

test("bad input: not GGUF, cut short, wrong version, absurd counts", () => {
  assert.deepEqual(readGgufMoeHeader(Buffer.from("hello world")), { ok: false, error: "not-gguf" });
  const { buf } = buildGguf(base);
  assert.deepEqual(readGgufMoeHeader(buf.subarray(0, buf.length - 10)), { ok: false, error: "truncated" });
  const v9 = Buffer.from(buf); v9.writeUInt32LE(9, 4);
  assert.deepEqual(readGgufMoeHeader(v9), { ok: false, error: "unsupported-version" });
  const huge = Buffer.from(buf); huge.writeBigUInt64LE(10_000_000n, 16);
  assert.deepEqual(readGgufMoeHeader(huge), { ok: false, error: "malformed" });
});
