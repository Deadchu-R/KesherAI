import { open } from "node:fs/promises";

/**
 * Reads a GGUF file's key/value header (not its tensors): the model's
 * architecture and settings, e.g. whether it carries a multi-token prediction
 * (MTP / NextN) head. Arrays are skipped without being read into memory (the
 * tokenizer's are megabytes), and reading stops after `maxBytes`.
 *
 * Format: "GGUF", version (u32), tensor count (u64), key/value count (u64),
 * then each key (u64 length + UTF-8), its type (u32) and its value.
 */

/** A value from the header (arrays are left out). */
export type GgufValue = number | bigint | boolean | string;

const SIZES: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/**
 * Reads the header's scalar values.
 *
 * @param path - A `.gguf` file.
 * @param maxBytes - Stop after reading this much.
 * @param stopAt - Stop at the first key this returns true for (e.g. the tokenizer, which comes after the model's settings).
 * @returns Key → value, or undefined when the file is not GGUF.
 */
export async function readGgufHeader(path: string, maxBytes = 64 * 1024 ** 2, stopAt?: (key: string) => boolean): Promise<Map<string, GgufValue> | undefined> {
  const fh = await open(path, "r");
  try {
    let pos = 0;
    // Read in 1 MB pieces, not a system call per value (a tokenizer has ~150,000 strings; read one by one, a big
    // model's header took tens of seconds).
    let chunk = Buffer.alloc(0);
    let chunkAt = 0;
    const ensure = async (n: number) => {
      if (pos >= chunkAt && pos + n <= chunkAt + chunk.length) return;
      const size = Math.max(n, 1024 * 1024);
      const b = Buffer.alloc(size);
      const { bytesRead } = await fh.read(b, 0, size, pos);
      chunk = b.subarray(0, bytesRead);
      chunkAt = pos;
      if (bytesRead < n) throw new Error("short read");
    };
    const read = async (n: number): Promise<Buffer> => {
      await ensure(n);
      const b = chunk.subarray(pos - chunkAt, pos - chunkAt + n);
      pos += n;
      return b;
    };
    const u32 = async () => (await read(4)).readUInt32LE(0);
    const u64 = async () => (await read(8)).readBigUInt64LE(0);
    const str = async () => {
      const n = Number(await u64());
      if (n > 1024 * 1024) throw new Error("string too long");
      return (await read(n)).toString("utf8");
    };
    if ((await read(4)).toString("latin1") !== "GGUF") return undefined;
    await u32(); // version
    await u64(); // tensors
    const kvs = Number(await u64());
    const out = new Map<string, GgufValue>();
    for (let i = 0; i < kvs && pos < maxBytes; i++) {
      const key = await str();
      if (stopAt?.(key)) break;
      const type = await u32();
      if (type === 9) {
        // An array: skip it (strings by their lengths, numbers in one step).
        const t = await u32();
        const n = Number(await u64());
        if (t === 8) {
          for (let j = 0; j < n && pos < maxBytes; j++) {
            // The length first, then the jump: "pos += await …" would add to the old position.
            const len = Number(await u64());
            pos += len;
          }
        }
        else pos += n * (SIZES[t] ?? 0);
        continue;
      }
      if (type === 8) {
        out.set(key, await str());
        continue;
      }
      const size = SIZES[type];
      if (!size) break;
      const b = await read(size);
      const v: GgufValue =
        type === 0 ? b.readUInt8(0) : type === 1 ? b.readInt8(0) : type === 2 ? b.readUInt16LE(0) : type === 3 ? b.readInt16LE(0) : type === 4 ? b.readUInt32LE(0) : type === 5 ? b.readInt32LE(0) : type === 6 ? b.readFloatLE(0) : type === 7 ? b.readUInt8(0) !== 0 : type === 10 ? b.readBigUInt64LE(0) : type === 11 ? b.readBigInt64LE(0) : b.readDoubleLE(0);
      out.set(key, v);
    }
    return out;
  } catch {
    return undefined;
  } finally {
    await fh.close();
  }
}

/**
 * How many MTP (NextN) layers a model file has (Qwen3.5–3.8, DeepSeek, GLM carry them as `<arch>.nextn_predict_layers`).
 *
 * @param path - A `.gguf` file.
 * @returns The count (0 when there are none or the file cannot be read).
 */
export async function mtpLayers(path: string): Promise<number> {
  const h = await readGgufHeader(path).catch(() => undefined);
  if (!h) return 0;
  for (const [k, v] of h) if (k.endsWith(".nextn_predict_layers")) return Number(v) || 0;
  return 0;
}

/**
 * The share of a model's weights read for each token. A mixture-of-experts model (`<arch>.expert_count` and
 * `<arch>.expert_used_count`) reads only its chosen experts plus the parts every token uses (attention, shared
 * experts: about 5% of the file); a dense model reads all of it.
 *
 * @param header - The file's header ({@link readGgufHeader}).
 * @returns A share from 0.02 to 1, or undefined for a dense model.
 */
export function activeFractionFrom(header: Map<string, GgufValue>): number | undefined {
  let count = 0;
  let used = 0;
  for (const [k, v] of header) {
    if (k.endsWith(".expert_count")) count = Number(v) || 0;
    else if (k.endsWith(".expert_used_count")) used = Number(v) || 0;
  }
  if (count < 2 || used < 1 || used >= count) return undefined;
  return Math.min(1, Math.max(0.02, used / count + 0.05));
}

const fractions = new Map<string, number | undefined>();

/**
 * {@link activeFractionFrom} for a file, remembered per path, size and change time (the header is read once).
 *
 * @param path - A `.gguf` file.
 * @param size - Its size in bytes.
 * @param mtimeMs - When it last changed.
 */
export async function activeFractionOf(path: string, size: number, mtimeMs: number): Promise<number | undefined> {
  const key = `${path}|${size}|${mtimeMs}`;
  if (fractions.has(key)) return fractions.get(key);
  // The model's own settings come before the tokenizer: stop there (a few KB instead of megabytes).
  const h = path.toLowerCase().endsWith(".gguf") ? await readGgufHeader(path, 4 * 1024 ** 2, (k) => k.startsWith("tokenizer.")).catch(() => undefined) : undefined;
  const f = h ? activeFractionFrom(h) : undefined;
  fractions.set(key, f);
  return f;
}

const moeCounts = new Map<string, number>();

/**
 * The total number of experts in a MoE GGUF (`<arch>.expert_count`), for deciding how many to keep on the CPU when
 * the model does not fit in VRAM. Dense models return 0.
 *
 * @param path - A `.gguf` file.
 * @param size - Its size in bytes.
 * @param mtimeMs - When it last changed.
 * @returns The expert count, or 0 for dense / unreadable files.
 */
export async function moeExpertCount(path: string, size: number, mtimeMs: number): Promise<number> {
  const key = `${path}|${size}|${mtimeMs}`;
  const cached = moeCounts.get(key);
  if (cached !== undefined) return cached;
  const h = path.toLowerCase().endsWith(".gguf") ? await readGgufHeader(path, 4 * 1024 ** 2, (k) => k.startsWith("tokenizer.")).catch(() => undefined) : undefined;
  let count = 0;
  if (h) {
    for (const [k, v] of h) {
      if (k.endsWith(".expert_count")) {
        count = Number(v) || 0;
        break;
      }
    }
  }
  moeCounts.set(key, count);
  return count;
}
