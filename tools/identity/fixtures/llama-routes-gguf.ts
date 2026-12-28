// The header builder of packages/shared/src/gguf-moe.test.ts, for llama-routes.ts.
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
