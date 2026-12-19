/**
 * Reads the mixture-of-experts facts of a GGUF model from its header only: the expert count, how many experts a
 * token uses, the layer count and the tensor sizes. Nothing is loaded and no model runs; the caller reads the first
 * megabytes of the file (the header sits in front of the weights) and passes them in. Pure, so it also runs in tests
 * on a synthetic buffer. Used by `moe-offload.ts` to plan how a big MoE model is split between GPU and processor.
 */

/** What the header says about a model (numbers are bytes unless the name says otherwise). */
export interface GgufMoeHeader {
  /** `general.architecture`, e.g. "qwen3moe". */
  arch: string;
  /** Layers (`<arch>.block_count`). */
  blockCount: number;
  /** Experts per layer (`<arch>.expert_count`); 0 for a dense model. */
  expertCount: number;
  /** Experts a token uses (`<arch>.expert_used_count`); 0 for a dense model. */
  expertUsedCount: number;
  /** Trained context length, 0 when unknown. */
  contextLength: number;
  /** Embedding width, 0 when unknown. */
  embeddingLength: number;
  /** Attention heads, 0 when unknown. */
  headCount: number;
  /** Key/value heads (grouped attention), falls back to `headCount`. */
  headCountKv: number;
  /** Width of one key head (`<arch>.attention.key_length`); 0 when the file does not say (then embedding / heads). */
  keyLength: number;
  /** Width of one value head (`<arch>.attention.value_length`); 0 when the file does not say. */
  valueLength: number;
  /** Tensors in the file. */
  tensorCount: number;
  /** All weights. Exact when `fileSize` was given, else the last tensor is missing. */
  totalBytes: number;
  /** The expert tensors (`*_exps.*`): the part that can wait in RAM. */
  expertBytes: number;
  /** Everything else (attention, embeddings, shared experts): the part that belongs on the GPU. */
  nonExpertBytes: number;
}

/** Why a header could not be read. */
export type GgufMoeError = "not-gguf" | "truncated" | "unsupported-version" | "malformed";

/** The read result: the header or the reason it failed (`truncated` means: read more of the file and retry). */
export type GgufMoeResult = { ok: true; header: GgufMoeHeader } | { ok: false; error: GgufMoeError };

/** Limits so a damaged or hostile file cannot make the reader loop or allocate for long. */
const MAX_KV = 100_000;
const MAX_TENSORS = 200_000;
const MAX_STRING = 1 << 20;
const MAX_DIMS = 8;

/** Byte size of the fixed-size GGUF value types (0 u8 .. 12 f64); 8 (string) and 9 (array) are variable. */
const FIXED_SIZE: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/** A cursor over the buffer; any read past the end throws `Short`. */
class Short extends Error {}
class Reader {
  pos = 0;
  constructor(private readonly b: Buffer) {}
  private need(n: number): void {
    if (n < 0 || this.pos + n > this.b.length) throw new Short();
  }
  u32(): number { this.need(4); const v = this.b.readUInt32LE(this.pos); this.pos += 4; return v; }
  /** A u64 as a number; a value past 2^53 is clamped (no real file has one). */
  u64(): number { this.need(8); const v = this.b.readBigUInt64LE(this.pos); this.pos += 8; return v > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(v); }
  skip(n: number): void { this.need(n); this.pos += n; }
  str(): string {
    const n = this.u64();
    if (n > MAX_STRING) throw new RangeError("string");
    this.need(n);
    const s = this.b.toString("utf8", this.pos, this.pos + n);
    this.pos += n;
    return s;
  }
  /** Reads a number-valued scalar of type `t`, or skips the value and returns undefined. */
  value(t: number): number | string | undefined {
    if (t === 8) return this.str();
    if (t === 9) {
      const et = this.u32();
      const n = this.u64();
      const size = FIXED_SIZE[et];
      if (size !== undefined) this.skip(n * size);
      else if (et === 8) for (let i = 0; i < n; i++) this.skip(this.u64());
      else throw new RangeError("array");
      return undefined;
    }
    const size = FIXED_SIZE[t];
    if (size === undefined) throw new RangeError("type");
    if (t === 4 || t === 5) { this.skip(4); return t === 4 ? this.b.readUInt32LE(this.pos - 4) : this.b.readInt32LE(this.pos - 4); }
    if (t === 10 || t === 11) return this.u64();
    this.skip(size);
    return undefined;
  }
}

/**
 * Reads the MoE facts of a GGUF model from the start of its file.
 *
 * @param buf - The first bytes of the file: everything up to the end of the tensor list (a few MB is usual).
 * @param fileSize - The whole file's size in bytes; makes `totalBytes` and `expertBytes` exact.
 * @returns The header, or why it could not be read (`truncated`: pass more bytes).
 */
export function readGgufMoeHeader(buf: Buffer, fileSize?: number): GgufMoeResult {
  if (buf.length < 4 || buf.toString("latin1", 0, 4) !== "GGUF") return { ok: false, error: "not-gguf" };
  try {
    const r = new Reader(buf);
    r.skip(4);
    const version = r.u32();
    if (version < 2 || version > 3) return { ok: false, error: "unsupported-version" };
    const tensorCount = r.u64();
    const kvCount = r.u64();
    if (kvCount > MAX_KV || tensorCount > MAX_TENSORS) return { ok: false, error: "malformed" };
    const kv = new Map<string, number | string>();
    for (let i = 0; i < kvCount; i++) {
      const key = r.str();
      const v = r.value(r.u32());
      if (v !== undefined) kv.set(key, v);
    }
    const tensors: Array<{ name: string; offset: number }> = [];
    for (let i = 0; i < tensorCount; i++) {
      const name = r.str();
      const dims = r.u32();
      if (dims > MAX_DIMS) return { ok: false, error: "malformed" };
      r.skip(dims * 8 + 4);
      tensors.push({ name, offset: r.u64() });
    }
    const arch = String(kv.get("general.architecture") ?? "");
    const num = (k: string): number => { const v = kv.get(`${arch}.${k}`); return typeof v === "number" ? v : 0; };
    const align = Math.max(1, Number(kv.get("general.alignment")) || 32);
    const dataStart = Math.ceil(r.pos / align) * align;

    // A tensor's size is the gap to the next tensor's offset (the last one: to the end of the file, when known).
    const sorted = [...tensors].sort((a, b) => a.offset - b.offset);
    const end = fileSize !== undefined ? Math.max(0, fileSize - dataStart) : undefined;
    let expertBytes = 0;
    let totalBytes = 0;
    sorted.forEach((t, i) => {
      const next = i + 1 < sorted.length ? sorted[i + 1]!.offset : end;
      const size = next === undefined ? 0 : Math.max(0, next - t.offset);
      totalBytes += size;
      if (/_exps\./.test(t.name)) expertBytes += size;
    });
    const headCount = num("attention.head_count");
    return {
      ok: true,
      header: {
        arch,
        blockCount: num("block_count"),
        expertCount: num("expert_count"),
        expertUsedCount: num("expert_used_count"),
        contextLength: num("context_length"),
        embeddingLength: num("embedding_length"),
        headCount,
        headCountKv: num("attention.head_count_kv") || headCount,
        keyLength: num("attention.key_length"),
        valueLength: num("attention.value_length"),
        tensorCount,
        totalBytes,
        expertBytes,
        nonExpertBytes: totalBytes - expertBytes,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Short ? "truncated" : "malformed" };
  }
}

/** True when the model has several experts per layer, i.e. the offload plan applies. */
export function isMoeHeader(h: GgufMoeHeader): boolean {
  return h.expertCount > 1 && h.blockCount > 0;
}
