import assert from "node:assert/strict";
import test from "node:test";
import { readGgufMoeHeader } from "@kesher/shared";
import { fetchGgufHeader, ggufFit, kvBytesPerToken, kvProfile, type FetchLike } from "./gguf-fit.js";
import type { MemoryBudget } from "./fit.js";

const GB = 1024 ** 3;

/** A synthetic GGUF header (metadata + tensor list, no weights), like a Llama 3 8B: 32 layers, 8 KV heads of 128. */
function gguf(opts: { layers?: number; kvHeads?: number; keyLength?: number; ctx?: number; padTokens?: number } = {}): Buffer {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  const kvs: Buffer[] = [Buffer.concat([str("general.architecture"), u32(8), str("llama")])];
  const n = (k: string, v: number) => kvs.push(Buffer.concat([str(`llama.${k}`), u32(4), u32(v)]));
  n("block_count", opts.layers ?? 32); n("context_length", opts.ctx ?? 131072); n("embedding_length", 4096);
  n("attention.head_count", 32); n("attention.head_count_kv", opts.kvHeads ?? 8);
  if (opts.keyLength) { n("attention.key_length", opts.keyLength); n("attention.value_length", opts.keyLength); }
  // A tokenizer list makes the header big (a real one is megabytes).
  const pad = opts.padTokens ?? 0;
  if (pad) kvs.push(Buffer.concat([str("tokenizer.ggml.tokens"), u32(9), u32(8), u64(pad), ...Array.from({ length: pad }, (_, i) => str(`token-${i}-xxxxxxxxxxxxxxxx`))]));
  const info = [Buffer.concat([str("token_embd.weight"), u32(2), u64(8), u64(8), u32(0), u64(0)])];
  return Buffer.concat([Buffer.from("GGUF"), u32(3), u64(1), u64(kvs.length), ...kvs, ...info, Buffer.alloc(4096)]);
}

const pc3090: MemoryBudget = { vram: 24 * GB, ram: 96 * GB, unified: false };

test("KV cache per token from the header: layers × KV heads × (key + value) × bytes", () => {
  const r = readGgufMoeHeader(gguf());
  assert.ok(r.ok);
  // 32 × 8 × (128 + 128) × 2 = 128 KiB per token at f16 (Llama 3 8B's known figure).
  assert.equal(kvBytesPerToken(r.header), 128 * 1024);
  assert.equal(kvBytesPerToken(r.header, 1), 64 * 1024);
  // An explicit key length wins over embedding / heads.
  const g = readGgufMoeHeader(gguf({ keyLength: 256 }));
  assert.ok(g.ok);
  assert.equal(kvBytesPerToken(g.header), 32 * 8 * 512 * 2);
});

test("an 8B Q4 file fits a 24 GB card at 8k, and the largest GPU context is reported", () => {
  const r = readGgufMoeHeader(gguf());
  assert.ok(r.ok);
  const f = ggufFit(r.header, 4.9 * GB, pc3090);
  assert.ok(f);
  assert.equal(f.fit, "gpu");
  assert.equal(f.contextTokens, 8192);
  assert.equal(f.kvBytes, 8192 * 128 * 1024);
  // (24 − 1.44 − 4.9 − 0.5) GB / 128 KiB ≈ 138k tokens, clamped to the trained 131072.
  assert.equal(f.maxGpuContext, 131072);
  assert.equal(f.layers, 32);
});

test("a long context turns a fitting model into partial, and a 70B is too big on a small PC", () => {
  const r = readGgufMoeHeader(gguf());
  assert.ok(r.ok);
  const f = ggufFit(r.header, 4.9 * GB, { vram: 8 * GB, ram: 32 * GB, unified: false }, { contextTokens: 65536 });
  assert.equal(f?.fit, "partial");
  assert.ok((f?.maxGpuContext ?? 0) < 65536 && (f?.maxGpuContext ?? 0) > 0);
  const big = readGgufMoeHeader(gguf({ layers: 80 }));
  assert.ok(big.ok);
  assert.equal(ggufFit(big.header, 40 * GB, { vram: 8 * GB, ram: 16 * GB, unified: false })?.fit, "too-big");
  assert.equal(ggufFit(big.header, 40 * GB, { vram: 8 * GB, ram: 16 * GB, unified: false })?.maxGpuContext, 0);
});

test("the context never goes past the trained one", () => {
  const r = readGgufMoeHeader(gguf({ ctx: 4096 }));
  assert.ok(r.ok);
  assert.equal(ggufFit(r.header, 4.9 * GB, pc3090, { contextTokens: 32768 })?.contextTokens, 4096);
});

test("a header without layer or head counts gives no fit", () => {
  const r = readGgufMoeHeader(gguf({ layers: 0 }));
  assert.ok(r.ok);
  assert.equal(ggufFit(r.header, 4.9 * GB, pc3090), undefined);
});

/** A fake server holding `file`: answers ranges with 206, or the whole file with 200 when `ranges` is false. */
function server(file: Buffer, ranges = true): { fetch: FetchLike; asked: number[] } {
  const asked: number[] = [];
  const fetch: FetchLike = async (_url, init) => {
    const m = /bytes=0-(\d+)/.exec(init.headers.range ?? "");
    const end = m ? Number(m[1]) : file.length - 1;
    asked.push(end + 1);
    const body = ranges ? file.subarray(0, end + 1) : file;
    // In small pieces, like a network stream.
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < body.length; i += 1000) c.enqueue(new Uint8Array(body.subarray(i, i + 1000)));
        c.close();
      },
    });
    return new Response(stream, { status: ranges ? 206 : 200 });
  };
  return { fetch, asked };
}

test("reads only the start of the file with a range request", async () => {
  const file = Buffer.concat([gguf(), Buffer.alloc(200_000)]);
  const s = server(file);
  const r = await fetchGgufHeader("https://example.invalid/m.gguf", file.length, { fetch: s.fetch, firstBytes: 8192 });
  assert.ok(r.ok);
  assert.equal(r.header.blockCount, 32);
  assert.deepEqual(s.asked, [8192]);
});

test("asks for more while the header is cut, up to the limit", async () => {
  const file = Buffer.concat([gguf({ padTokens: 3000 }), Buffer.alloc(10_000)]);
  const s = server(file);
  const r = await fetchGgufHeader("https://example.invalid/m.gguf", file.length, { fetch: s.fetch, firstBytes: 4096, maxBytes: 1024 ** 2 });
  assert.ok(r.ok);
  assert.deepEqual(s.asked, [4096, 16384, 65536, 262144]);
  const capped = await fetchGgufHeader("https://example.invalid/m.gguf", file.length, { fetch: server(file).fetch, firstBytes: 4096, maxBytes: 16384 });
  assert.deepEqual(capped, { ok: false, error: "truncated" });
});

test("a server that ignores the range is read only up to the asked size", async () => {
  const file = Buffer.concat([gguf(), Buffer.alloc(500_000)]);
  const r = await fetchGgufHeader("https://example.invalid/m.gguf", file.length, { fetch: server(file, false).fetch, firstBytes: 8192 });
  assert.ok(r.ok);
});

test("not a GGUF file, and an HTTP error", async () => {
  const r = await fetchGgufHeader("https://example.invalid/x", 10, { fetch: server(Buffer.from("<html>not found</html>")).fetch });
  assert.deepEqual(r, { ok: false, error: "not-gguf" });
  const bad: FetchLike = async () => new Response("no", { status: 401 });
  await assert.rejects(fetchGgufHeader("https://example.invalid/x", 10, { fetch: bad }), /HTTP 401/);
});

test("KV profile: each context at f16 / q8_0 / q4_0, cut at the trained context, and a suggestion", () => {
  const r = readGgufMoeHeader(gguf({ ctx: 131072 }));
  assert.ok(r.ok);
  const p = kvProfile(r.header, 19 * GB, pc3090);
  assert.ok(p);
  assert.deepEqual(p.rows.map((x) => x.context), [4096, 8192, 16384, 32768, 65536, 131072]);
  // 128 KiB per token at f16: 32k tokens = 4 GiB; q8_0 is 17/32 of it, q4_0 9/32.
  const at32k = p.rows.find((x) => x.context === 32768)!;
  assert.equal(at32k.kv.f16, 4 * GB);
  assert.equal(at32k.kv.q8_0, Math.round(4 * GB * 17 / 32));
  assert.equal(at32k.kv.q4_0, Math.round(4 * GB * 9 / 32));
  // 19 GB of weights on a 24 GB card: f16 runs out before 32k, q8_0 reaches it.
  assert.equal(at32k.fitsGpu.f16, false);
  assert.equal(at32k.fitsGpu.q8_0, true);
  assert.ok(p.maxGpuContext.f16 < 32768 && p.maxGpuContext.q4_0 > p.maxGpuContext.q8_0);
  assert.deepEqual(p.suggest, { type: "q8_0", context: 32768 });
  // A model too big for the card: nothing fits; the suggestion says 0.
  const none = kvProfile(r.header, 30 * GB, pc3090);
  assert.ok(none);
  assert.equal(none.maxGpuContext.q4_0, 0);
  assert.equal(none.suggest.context, 0);
  // A short trained context: listed up to it, the goal is clamped to it.
  const short = readGgufMoeHeader(gguf({ ctx: 10000 }));
  assert.ok(short.ok);
  const s = kvProfile(short.header, 4 * GB, pc3090)!;
  assert.deepEqual(s.rows.map((x) => x.context), [4096, 8192, 10000]);
  assert.deepEqual(s.suggest, { type: "f16", context: 10000 });
});
