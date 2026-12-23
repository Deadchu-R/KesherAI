/** Golden fixtures of gguf-moe.ts, moe-offload.ts and llamacpp.ts's launch profile for tests/engine_moe.rs (K124). Made up. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LlamaEngine as L } from "../../../packages/core/src/llamacpp.js";
import { planMoeOffload, readGgufMoeHeader, supportsMoeCache, type MoeMachine } from "../../../packages/shared/src/index.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
type Kv = [string, number, number | string | Buffer];
const value = (t: number, v: number | string | Buffer) => (Buffer.isBuffer(v) ? v : t === 8 ? str(String(v)) : t === 10 || t === 11 ? u64(Number(v)) : u32(Number(v)));
const gguf = (kv: Kv[], tensors: Array<[string, number]>, version = 3) => Buffer.concat([
  Buffer.from("GGUF"), u32(version), u64(tensors.length), u64(kv.length),
  ...kv.flatMap(([k, t, v]) => [str(k), u32(t), value(t, v)]),
  ...tensors.flatMap(([name, offset]) => [str(name), u32(1), u64(8), u32(0), u64(offset)]),
]);
const G = 1024 ** 3;
const model = (arch: string, blocks: number, experts: number, expertGb: number, restGb: number, more: Kv[] = []) => {
  const kv: Kv[] = [["general.architecture", 8, arch], [`${arch}.block_count`, 4, blocks], [`${arch}.expert_count`, 4, experts], [`${arch}.expert_used_count`, 4, Math.min(experts, 8)],
    [`${arch}.context_length`, 4, 131072], [`${arch}.embedding_length`, 4, 4096], [`${arch}.attention.head_count`, 4, 32], ...more];
  const rest = Math.round(restGb * G);
  const all = rest + Math.round(expertGb * G);
  return { buf: gguf(kv, [["token_embd.weight", 0], ["blk.0.ffn_gate_exps.weight", rest], ["output.weight", all]]), size: all };
};
const models = [
  model("qwen3moe", 48, 128, 40, 4, [["qwen3moe.attention.head_count_kv", 4, 8]]),
  model("qwen3moe", 64, 64, 300, 10.25),
  model("gpt-oss", 36, 4, 10, 2),
  model("llama", 32, 0, 0, 12.25),
  model("llama", 80, 0, 0, 40),
];
const extras: Kv[] = [
  ["tokens", 9, Buffer.concat([u32(8), u64(2), str("a"), str("bc")])], ["scores", 9, Buffer.concat([u32(4), u64(2), u32(1), u32(2)])],
  ["flag", 7, Buffer.from([1])], ["ratio", 12, u64(3)], ["signed", 5, -4], ["general.alignment", 4, 64],
];
const good = gguf([["general.architecture", 8, "a"], ["a.block_count", 10, 4], ...extras], [["t", 0], ["blk.0.x_exps.weight", 100]]);
const headers: Array<[Buffer, number | undefined]> = [
  ...models.map((m): [Buffer, number] => [m.buf, m.size]),
  [good, 5000], [good, undefined], [good.subarray(0, 40), 5000], [good.subarray(0, good.length - 3), undefined], [Buffer.from("GGU"), 1], [Buffer.from("nope nope"), 9],
  [gguf([], [], 1), 100], [gguf([], [], 4), 100], [gguf([["x", 99, 1]], []), 100], [gguf([["x", 9, Buffer.concat([u32(9), u64(1)])]], []), 100],
  [gguf([["x", 8, Buffer.concat([u64(2 << 20)])]], []), 100], [gguf([], [["t", 0]]), 0],
];
for (const [buf, size] of headers) {
  const r = readGgufMoeHeader(buf, size);
  add("header", { hex: buf.toString("hex"), ...(size === undefined ? {} : { size }) }, r.ok
    ? [r.header.arch, r.header.blockCount, r.header.expertCount, r.header.expertUsedCount, r.header.contextLength, r.header.embeddingLength, r.header.headCount, r.header.headCountKv, r.header.tensorCount, r.header.totalBytes, r.header.expertBytes, r.header.nonExpertBytes]
    : r.error);
}
const machines: MoeMachine[] = [
  { kind: "nvidia", vramGb: 24, ramGb: 64, cpuThreads: 24 }, { kind: "nvidia", vramGb: 12.5, ramGb: 128, cpuThreads: 1 }, { kind: "amd", vramGb: 48, ramGb: 16, cpuThreads: 16 },
  { kind: "amd", vramGb: 8, ramGb: 5.75, cpuThreads: 7 }, { kind: "apple", vramGb: 0, ramGb: 96, cpuThreads: 12 }, { kind: "apple", vramGb: 0, ramGb: 16, cpuThreads: 8 },
  { kind: "cpu", vramGb: 0, ramGb: 64, cpuThreads: 32 }, { kind: "cpu", vramGb: 0, ramGb: 4, cpuThreads: 4 },
];
for (const [index, m] of models.entries()) {
  const r = readGgufMoeHeader(m.buf, m.size);
  if (!r.ok) throw new Error("a model");
  for (const machine of machines) for (const opts of [{}, { ctx: 65536 }, { ctx: 4096, moeCache: true }, { useOverride: true }]) {
    const p = planMoeOffload(r.header, machine, opts);
    add("plan", { model: index, machine, ...opts }, [p.moe, p.nCpuMoe, p.flags, p.fits, p.reason.he, p.reason.en]);
  }
}
for (const help of ["", "  --moe-cache-mib N", "-x, --moe-cache-mib N", "--moe-cache-mibs", "a--moe-cache-mib", "--moe-cache-mib=1"]) add("help", { help }, supportsMoeCache(help));
const folder = mkdtempSync(join(tmpdir(), "moe-"));
try {
  for (const [index, m] of models.entries()) {
    // Only the header is on disk, so the sizes are those of a short file: the same on both sides.
    const file = join(folder, "m.gguf");
    writeFileSync(file, m.buf);
    for (const machine of machines) for (const args of [[], ["-fa", "1"], ["--cache-type-k", "f16"], ["--flash-attn", "on", "-ctv", "f16"]]) {
      add("profile", { model: index, machine, args }, await L.launchProfileArgs(file, args, machine));
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
writeGolden("engine-moe", cases);
