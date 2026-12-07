import { createReadStream } from "node:fs";
import { open, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/**
 * A knowledge base's index on disk, read and written a piece at a time so its size never becomes the app's heap
 * (06.12: the PC's heap passed 1.2 GB, 383 MB of it one `JSON.parse` of a whole index at start).
 *
 * Format 2, per base `<id>`, one "generation" per write:
 * - `<id>.<gen>.idx`: one JSON line per indexed file or web page: `{"k":key,"mtime","size","passages":[{source,page,text,vi?}]}`.
 * - `<id>.<gen>.vec`: the vectors as float32, `dim` numbers each, one after another; `vi` is a passage's place.
 * - `<id>.man.json`: the small manifest kept in memory: the generation, the embedding model, and per file its times,
 *   counts and the byte range of its line in the `.idx`. Writing it (rename over the old one) is the switch to a new
 *   generation, so a crash mid-write leaves the old generation whole; files of other generations are removed later.
 *
 * Format 1 (`<id>.json` with every passage, vectors in `<id>.vec`) and format 0 (vectors inside the JSON) are read once
 * with a streaming scanner ({@link legacyEntries}) and migrated to format 2.
 */

/** One passage as stored. */
export interface StoredPassage {
  source: string;
  page: number;
  text: string;
  /** Its vector's place in the `.vec` file. */
  vi?: number;
}

/** One passage with its vector in hand (for writing). */
export interface PassageIn {
  source: string;
  page: number;
  text: string;
  vec?: Float32Array;
}

/** A file's line in the manifest. */
export interface ManifestEntry {
  mtime: number;
  size: number;
  /** Passages. */
  n: number;
  /** Passages with a vector. */
  nvec: number;
  /** Byte offset and length of its line in the `.idx`. */
  off: number;
  len: number;
}

/** A base's manifest: everything about its index that stays in memory. */
export interface Manifest {
  v: 2;
  gen: number;
  dim?: number;
  vecModel?: string;
  indexedAt?: string;
  error?: string;
  files: Map<string, ManifestEntry>;
}

/** An empty manifest (a base never indexed). */
export const emptyManifest = (): Manifest => ({ v: 2, gen: 0, files: new Map() });

const manPath = (dir: string, id: string) => join(dir, `${id}.man.json`);
/** The `.idx` file of a generation. */
export const idxPath = (dir: string, id: string, gen: number) => join(dir, `${id}.${gen}.idx`);
/** The `.vec` file of a generation. */
export const vecPath = (dir: string, id: string, gen: number) => join(dir, `${id}.${gen}.vec`);

/**
 * Reads a base's manifest.
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @returns The manifest, or undefined when the base has none (never indexed, or still in an old format).
 */
export async function readManifest(dir: string, id: string): Promise<Manifest | undefined> {
  let raw: string;
  try {
    raw = await readFile(manPath(dir, id), "utf8");
  } catch {
    return undefined;
  }
  const m = JSON.parse(raw) as Omit<Manifest, "files"> & { files: Array<[string, number, number, number, number, number, number]> };
  if (m.v !== 2) return undefined;
  const files = new Map<string, ManifestEntry>();
  for (const [k, mtime, size, n, nvec, off, len] of m.files) files.set(k, { mtime, size, n, nvec, off, len });
  return { ...m, files };
}

/**
 * Writes a manifest (to a temporary name, then renamed over the old one: the switch is one step).
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @param m - The manifest.
 */
export async function writeManifest(dir: string, id: string, m: Manifest): Promise<void> {
  const files = [...m.files].map(([k, e]) => [k, e.mtime, e.size, e.n, e.nvec, e.off, e.len]);
  const tmp = uniqueTmp(manPath(dir, id));
  await writeFile(tmp, JSON.stringify({ ...m, files }));
  await replaceFile(tmp, manPath(dir, id));
}

/**
 * Reads one file's line from a generation's `.idx` (a single positioned read of its bytes).
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @param gen - The generation.
 * @param e - The file's manifest entry.
 * @returns Its passages.
 */
export async function readRecord(dir: string, id: string, gen: number, e: ManifestEntry): Promise<StoredPassage[]> {
  const fh = await open(idxPath(dir, id, gen), "r");
  try {
    const buf = Buffer.alloc(e.len);
    await fh.read(buf, 0, e.len, e.off);
    return (JSON.parse(buf.toString("utf8")) as { passages: StoredPassage[] }).passages;
  } finally {
    await fh.close();
  }
}

/**
 * Streams every file of a generation in the manifest's order, one parsed line at a time (memory: one line).
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @param m - The manifest.
 */
export async function* records(dir: string, id: string, m: Manifest): AsyncGenerator<{ key: string; passages: StoredPassage[] }> {
  if (!m.files.size) return;
  const fh = await open(idxPath(dir, id, m.gen), "r").catch(() => undefined);
  if (!fh) return;
  try {
    // Lines are read in the order they were written, with one shared buffer that grows only for a longer line.
    let buf = Buffer.alloc(1024 * 1024);
    for (const [key, e] of m.files) {
      if (e.len > buf.length) buf = Buffer.alloc(e.len);
      const { bytesRead } = await fh.read(buf, 0, e.len, e.off);
      if (bytesRead < e.len) continue;
      yield { key, passages: (JSON.parse(buf.toString("utf8", 0, e.len)) as { passages: StoredPassage[] }).passages };
    }
  } finally {
    await fh.close();
  }
}

/**
 * Streams a generation's vectors in chunks (`chunk` vectors per read), never the whole file.
 *
 * @param path - The `.vec` file.
 * @param dim - Numbers per vector.
 * @param chunk - Vectors per read.
 * @returns The first vector's place and the chunk's numbers.
 */
export async function* vectorChunks(path: string, dim: number, chunk = 1024): AsyncGenerator<{ start: number; data: Float32Array }> {
  if (!dim) return;
  const fh = await open(path, "r").catch(() => undefined);
  if (!fh) return;
  try {
    const buf = Buffer.alloc(dim * 4 * chunk);
    for (let start = 0; ; start += chunk) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, start * dim * 4);
      const count = Math.floor(bytesRead / (dim * 4));
      if (!count) return;
      yield { start, data: new Float32Array(buf.buffer, buf.byteOffset, count * dim) };
      if (count < chunk) return;
    }
  } finally {
    await fh.close();
  }
}

/**
 * Reads the vectors of places `from`..`to` (inclusive) from an open `.vec` file.
 *
 * @param fh - The open file.
 * @param dim - Numbers per vector.
 * @param from - The first place.
 * @param to - The last place.
 * @returns The numbers (a copy, safe to keep), or undefined when the file is shorter.
 */
export async function readVectors(fh: FileHandle, dim: number, from: number, to: number): Promise<Float32Array | undefined> {
  const bytes = (to - from + 1) * dim * 4;
  const buf = Buffer.alloc(bytes);
  const { bytesRead } = await fh.read(buf, 0, bytes, from * dim * 4);
  if (bytesRead < bytes) return undefined;
  return new Float32Array(buf.buffer, buf.byteOffset, bytes / 4);
}

/** Writes a new generation one file at a time; {@link IndexWriter.commit} switches to it. */
export class IndexWriter {
  private off = 0;
  private count = 0;
  /** The vectors' length (set by the first vector written). */
  dim = 0;
  readonly files = new Map<string, ManifestEntry>();

  private constructor(
    private readonly dir: string,
    private readonly id: string,
    readonly gen: number,
    private readonly idx: FileHandle,
    private readonly vec: FileHandle,
  ) {}

  /**
   * Opens a new generation's files.
   *
   * @param dir - The knowledge folder.
   * @param id - The base.
   * @param gen - The new generation (higher than the current one).
   */
  static async create(dir: string, id: string, gen: number): Promise<IndexWriter> {
    const idx = await open(idxPath(dir, id, gen), "w");
    const vec = await open(vecPath(dir, id, gen), "w").catch(async (e: unknown) => {
      await idx.close();
      throw e;
    });
    return new IndexWriter(dir, id, gen, idx, vec);
  }

  /**
   * Adds one file's passages (and their vectors, when they have them of the index's length).
   *
   * @param key - The file's path or the page's URL.
   * @param mtime - When it changed (or was fetched).
   * @param size - Its size.
   * @param passages - Its passages.
   */
  async add(key: string, mtime: number, size: number, passages: PassageIn[]): Promise<void> {
    const out: StoredPassage[] = [];
    const vecs: Float32Array[] = [];
    for (const { vec, ...p } of passages) {
      if (vec?.length) this.dim ||= vec.length;
      if (vec?.length && vec.length === this.dim) {
        vecs.push(vec);
        out.push({ ...p, vi: this.count + vecs.length - 1 });
      } else out.push(p);
    }
    if (vecs.length) {
      const all = new Float32Array(vecs.length * this.dim);
      vecs.forEach((v, i) => all.set(v, i * this.dim));
      await this.vec.write(Buffer.from(all.buffer, all.byteOffset, all.byteLength));
      this.count += vecs.length;
    }
    const line = Buffer.from(`${JSON.stringify({ k: key, mtime, size, passages: out })}\n`, "utf8");
    await this.idx.write(line);
    this.files.set(key, { mtime, size, n: out.length, nvec: vecs.length, off: this.off, len: line.length - 1 });
    this.off += line.length;
  }

  /**
   * Adds one file's passages as they are, with their vector places unchanged (a migration that keeps the old vectors
   * file whole; see {@link commit}'s `vecFrom`).
   *
   * @param key - The file's path or the page's URL.
   * @param mtime - When it changed.
   * @param size - Its size.
   * @param passages - Its passages, `vi` as in the kept vectors file.
   */
  async addStored(key: string, mtime: number, size: number, passages: StoredPassage[]): Promise<void> {
    const line = Buffer.from(`${JSON.stringify({ k: key, mtime, size, passages })}\n`, "utf8");
    await this.idx.write(line);
    this.files.set(key, { mtime, size, n: passages.length, nvec: passages.filter((p) => typeof p.vi === "number").length, off: this.off, len: line.length - 1 });
    this.off += line.length;
  }

  /**
   * Closes the files and switches the base to this generation (the manifest's rename is the switch).
   *
   * @param meta - The embedding model, when indexed, and the last error.
   * @param keep - A whole vectors file to use as this generation's (moved, not copied), with its vectors' length.
   * @returns The new manifest.
   */
  async commit(meta: { vecModel?: string; indexedAt?: string; error?: string }, keep?: { vecFrom: string; dim: number }): Promise<Manifest> {
    await this.idx.close();
    await this.vec.close();
    if (keep) {
      await rm(vecPath(this.dir, this.id, this.gen), { force: true });
      await rename(keep.vecFrom, vecPath(this.dir, this.id, this.gen));
      this.dim = keep.dim;
    }
    const m: Manifest = { v: 2, gen: this.gen, ...(this.dim ? { dim: this.dim } : {}), ...meta, files: this.files };
    await writeManifest(this.dir, this.id, m);
    return m;
  }

  /** Closes and deletes this generation's files (the run failed; the base keeps its current generation). */
  async abort(): Promise<void> {
    await this.idx.close().catch(() => undefined);
    await this.vec.close().catch(() => undefined);
    await rm(idxPath(this.dir, this.id, this.gen), { force: true }).catch(() => undefined);
    await rm(vecPath(this.dir, this.id, this.gen), { force: true }).catch(() => undefined);
  }
}

/**
 * Deletes a base's files of other generations, and with `all` every file of the base (old formats too). A file a search
 * still has open is left for the next time (Windows refuses to delete it).
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @param keep - The generation to keep.
 * @param all - Delete everything of the base.
 */
export async function removeOtherGenerations(dir: string, id: string, keep: number, all = false): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const mine = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(\\d+)\\.(idx|vec)$`);
  for (const n of names) {
    const m = mine.exec(n);
    if (all ? n.startsWith(`${id}.`) : m && Number(m[1]) !== keep) await rm(join(dir, n), { force: true }).catch(() => undefined);
  }
}

/** @returns The bytes on disk of a base's current index (manifest, `.idx`, `.vec`, and an old-format file not yet migrated). */
export async function indexBytes(dir: string, id: string, gen: number | undefined): Promise<number> {
  const size = (f: string) => stat(f).then((s) => s.size, () => 0);
  let n = (await size(join(dir, `${id}.json`))) + (await size(join(dir, `${id}.vec`)));
  if (gen) n += (await size(manPath(dir, id))) + (await size(idxPath(dir, id, gen))) + (await size(vecPath(dir, id, gen)));
  return n;
}

/** What the legacy scanner finds: a top-level field (`dim`, `vecModel`, ...) or one file's entry. */
export type LegacyItem =
  | { kind: "meta"; key: string; value: unknown }
  | { kind: "file"; key: string; value: { mtime: number; size: number; passages: Array<{ source: string; page: number; text: string; vec?: number[]; vi?: number }> } };

/**
 * Reads an old-format index (`{"files":{key:{...},...},"dim":..}`) member by member, without ever holding the whole
 * text or the whole parsed object: a small scanner follows strings and depth, and each file's entry is parsed alone.
 *
 * @param path - The old `<id>.json`.
 */
export async function* legacyEntries(path: string): AsyncGenerator<LegacyItem> {
  let depth = 0;
  let inStr = false;
  let esc = false;
  let expectKey = false;
  let keyBuf: string | undefined;
  let key = "";
  let filesPending = false;
  let inFiles = false;
  let cap: string[] | undefined;
  let capFrom = 0;
  let capLevel = 0;
  for await (const chunk of createReadStream(path, { encoding: "utf8", highWaterMark: 1024 * 1024 }) as AsyncIterable<string>) {
    if (cap) capFrom = 0;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') {
          inStr = false;
          if (keyBuf !== undefined) {
            key = JSON.parse(`"${keyBuf}"`) as string;
            keyBuf = undefined;
            continue;
          }
        }
        if (keyBuf !== undefined) keyBuf += c;
        continue;
      }
      if (c === '"') {
        inStr = true;
        if (expectKey && !cap) keyBuf = "";
        continue;
      }
      if (cap) {
        if ((c === "," || c === "}" || c === "]") && depth === capLevel) {
          cap.push(chunk.slice(capFrom, i));
          const value = JSON.parse(cap.join("").trim()) as unknown;
          cap = undefined;
          yield capLevel === 1 ? { kind: "meta", key, value } : ({ kind: "file", key, value } as LegacyItem);
        } else {
          if (c === "{" || c === "[") depth++;
          else if (c === "}" || c === "]") depth--;
          continue;
        }
      }
      const member = depth === 1 || (inFiles && depth === 2);
      if (c === "{") {
        depth++;
        if (filesPending && depth === 2) {
          inFiles = true;
          filesPending = false;
        }
        if (depth === 1 || (inFiles && depth === 2)) expectKey = true;
      } else if (c === "[") depth++;
      else if (c === "}" || c === "]") {
        if (inFiles && depth === 2) inFiles = false;
        depth--;
      } else if (c === "," && member) expectKey = true;
      else if (c === ":" && member) {
        expectKey = false;
        if (depth === 1 && key === "files") filesPending = true;
        else {
          cap = [];
          capFrom = i + 1;
          capLevel = depth;
        }
      }
    }
    if (cap) cap.push(chunk.slice(capFrom));
  }
}
