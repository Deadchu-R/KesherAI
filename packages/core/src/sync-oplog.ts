/**
 * sync_oplog: a delta sync engine for sync between this computer's (desktop) store and the phone's local
 * SQLite (`sqlite-vec.c`), over the hub/Tailscale. Chunks (cross-modal: text, image, audio) carry a vector
 * quantized to 1 bit per dimension, packed as `bit[512]` (64 bytes, one bit per sign), so a batch is small
 * enough for a phone to pull over the network. The phone searches with Hamming distance in its own
 * `sqlite-vec` (vec0, `bit` distance) and asks only for entries newer than its last seen sequence.
 *
 * - Every write gets a strictly increasing `seq` (the watermark): a client says `since` and gets the delta.
 * - Deletions are tombstones (no payload), so they also sync as deltas.
 * - Compactness: the store keeps one JSON file per kind (like the memory store); a compaction drops entries
 *   every client already saw.
 */
import { readFile, writeFile } from "node:fs/promises";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/** A quantized chunk: the smallest syncable unit. */
export interface SyncEntry {
  /** Strictly increasing per store (the delta watermark). */
  seq: number;
  /** The chunk's id (stable across devices). */
  id: string;
  /** Which modality it came from: text, image or audio (cross-modal retrieval). */
  kind: "text" | "image" | "audio";
  /** The searchable payload (text, or a caption/description of the media). */
  text: string;
  /** The 1-bit quantized vector, hex (64 bytes = bit[512]). */
  vec512: string;
  /** Unix ms of the write. */
  at: number;
  /** True when deleted on the desktop (a tombstone: the phone drops it too). */
  deleted?: boolean;
}

/** A client's delta request: everything newer than its watermark. */
export interface DeltaOptions {
  /** The last seq the client saw (0 = everything). */
  since: number;
  /** At most this many entries (a batch); the client repeats with the new watermark. */
  limit?: number;
}

/** The whole oplog as stored. */
interface OplogFile {
  seq: number;
  entries: SyncEntry[];
}

const MAX_DIMS = 512;

/**
 * Quantizes a float vector to `bit[512]`: one bit per dimension (its sign), packed little-end-first into
 * 64 bytes and hexed. Works with any vector of up to 512 dims (padded with zeros); the phone indexes the
 * same packing, so Hamming distance in `sqlite-vec` compares the two.
 *
 * @param v - The float vector (any length up to 512; beyond 512 it is truncated).
 * @returns 128 hex characters (64 bytes) for the `bit[512]` column.
 */
export function quantize512(v: readonly number[]): string {
  const bytes = Buffer.alloc(MAX_DIMS / 8);
  for (let i = 0; i < Math.min(v.length, MAX_DIMS); i++) {
    if (v[i]! >= 0) bytes[i >> 3] |= 1 << (i & 7);
  }
  return bytes.toString("hex");
}

/**
 * Hamming distance between two `bit[512]` vectors (hex). 0 = identical, 512 = opposite.
 *
 * @param a - A hex vector from {@link quantize512}.
 * @param b - Another hex vector.
 * @returns The count of differing bits (undefined when a vector is malformed).
 */
export function hamming512(a: string, b: string): number | undefined {
  if (!/^[0-9a-f]{128}$/i.test(a) || !/^[0-9a-f]{128}$/i.test(b)) return undefined;
  const A = Buffer.from(a, "hex");
  let d = 0;
  const B = Buffer.from(b, "hex");
  for (let i = 0; i < 64; i++) {
    let x = A[i]! ^ B[i]!;
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

/** The oplog: appends with a watermark, deltas by seq, tombstones, compaction and a simple search. */
export class SyncOplog {
  private cache: OplogFile | undefined;
  private writes: Promise<void> = Promise.resolve();

  /** @param file - The oplog's JSON file. */
  constructor(private file: string) {}

  /** Everything (read once, then kept). */
  private async data(): Promise<OplogFile> {
    if (this.cache) return this.cache;
    try {
      const d = JSON.parse(await readFile(this.file, "utf8")) as Partial<OplogFile>;
      this.cache = { seq: typeof d.seq === "number" ? d.seq : 0, entries: Array.isArray(d.entries) ? d.entries : [] };
    } catch {
      this.cache = { seq: 0, entries: [] };
    }
    return this.cache;
  }

  private save(): Promise<void> {
    this.writes = this.writes.then(async () => {
      if (!this.cache) return;
      const tmp = uniqueTmp(this.file);
      await writeFile(tmp, JSON.stringify(this.cache));
      await replaceFile(tmp, this.file);
    });
    return this.writes;
  }

  /**
   * Appends (or updates) a chunk: a same id updates in place and re-syncs (a new seq), so the phone sees
   * the change as a delta.
   *
   * @param e - The chunk without seq and at (they are assigned here); vec512 must be a valid bit[512].
   * @returns The stored entry with its watermark.
   */
  async append(e: Omit<SyncEntry, "seq" | "at"> & { at?: number }): Promise<SyncEntry> {
    if (!/^[0-9a-f]{128}$/i.test(e.vec512)) throw new Error("vec512 must be 64 bytes hex (bit[512]).");
    if (!e.id) throw new Error("id is required.");
    if (e.kind !== "text" && e.kind !== "image" && e.kind !== "audio") throw new Error("kind must be text, image or audio.");
    const d = await this.data();
    const entry: SyncEntry = { seq: d.seq + 1, id: e.id, kind: e.kind, text: e.text.slice(0, 2000), vec512: e.vec512.toLowerCase(), at: e.at ?? Date.now(), ...(e.deleted ? { deleted: true } : {}) };
    d.seq = entry.seq;
    const old = d.entries.findIndex((x) => x.id === e.id);
    if (old >= 0) d.entries[old] = entry;
    else d.entries.push(entry);
    await this.save();
    return entry;
  }

  /**
   * The delta for one phone: every entry with seq above its watermark, oldest first, at most `limit`.
   *
   * @param o - The client's watermark and batch size.
   * @returns The batch and the watermark the client should store after applying it.
   */
  async delta(o: DeltaOptions): Promise<{ entries: SyncEntry[]; watermark: number; more: boolean }> {
    const d = await this.data();
    const since = Math.max(0, Math.floor(o.since) || 0);
    const limit = Math.min(Math.max(1, Math.floor(o.limit) || 200), 1000);
    const all = d.entries.filter((x) => x.seq > since).sort((a, b) => a.seq - b.seq);
    const entries = all.slice(0, limit);
    return { entries, watermark: entries.length ? entries[entries.length - 1]!.seq : since, more: all.length > entries.length };
  }

  /**
   * Marks a chunk deleted (a tombstone that syncs like any write).
   *
   * @param id - The chunk's id.
   * @returns True when it existed.
   */
  async remove(id: string): Promise<boolean> {
    const d = await this.data();
    const x = d.entries.find((x) => x.id === id);
    if (!x) return false;
    await this.append({ id, kind: x.kind, text: x.text, vec512: x.vec512, deleted: true });
    return true;
  }

  /**
   * Drops entries every client already saw (called by the status route with the lowest watermark in use).
   *
   * @param minSeen - The smallest seq still needed by any client.
   * @returns How many entries were dropped.
   */
  async compact(minSeen: number): Promise<number> {
    const d = await this.data();n    const before = d.entries.length;
    d.entries = d.entries.filter((x) => x.seq > minSeen);
    await this.save();
    return before - d.entries.length;
  }

  /**
   * A nearest-neighbour search by Hamming distance over the live (not deleted) chunks — the desktop's own
   * check that a synced phone can answer the same query.
   *
   * @param v - The query vector, quantized like the stored ones.
   * @param k - At most this many results.
   * @returns The k closest live chunks, closest first.
   */
  async search(v: string, k = 10): Promise<{ id: string; kind: string; text: string; distance: number }[]> {
    const d = await this.data();
    return d.entries
      .filter((x) => !x.deleted)
      .map((x) => ({ id: x.id, kind: x.kind, text: x.text, distance: hamming512(v, x.vec512) }))
      .filter((x): x is { id: string; kind: string; text: string; distance: number } => x.distance !== undefined)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, Math.max(1, Math.floor(k) || 10));
  }

  /** The status line for the routes: watermark, entries, per kind. */
  async status(): Promise<{ seq: number; entries: number; kinds: Record<string, number> }> {
    const d = await this.data();
    const kinds: Record<string, number> = {};
    for (const x of d.entries) kinds[x.kind] = (kinds[x.kind] ?? 0) + 1;
    return { seq: d.seq, entries: d.entries.length, kinds };
  }
}
