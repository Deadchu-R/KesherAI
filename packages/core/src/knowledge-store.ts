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
 * - `<id>.part.json`: while a long write runs, a checkpoint of the new generation (its files so far, the byte and vector
 *   counts written, the embedding model). A run stopped by a crash or an error picks up there ({@link IndexWriter.resume})
 *   instead of embedding every passage again (07.12: a first big embedding run started over after any crash).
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
/** The checkpoint of a generation being written. */
export const partPath = (dir: string, id: string) => join(dir, `${id}.part.json`);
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

/** A checkpoint of a generation being written, as saved in `<id>.part.json`. */
interface PartFile {
  v: 2;
  gen: number;
  dim: number;
  /** Vectors written. */
  count: number;
  /** Bytes of the `.idx` written. */
  off: number;
  vecModel?: string;
  files: Array<[string, number, number, number, number, number, number]>;
}

/** Reads a base's checkpoint, or undefined when it has none (or it cannot be read). */
async function readPart(dir: string, id: string): Promise<PartFile | undefined> {
  try {
    const p = JSON.parse(await readFile(partPath(dir, id), "utf8")) as PartFile;
    const whole = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
    return p.v === 2 && whole(p.gen) && whole(p.dim) && whole(p.count) && whole(p.off) && Array.isArray(p.files) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** Writes a new generation one file at a time; {@link IndexWriter.commit} switches to it. */
export class IndexWriter {
  private off = 0;
  private count = 0;
  /** Vectors written when the last checkpoint was saved (see {@link checkpoint}). */
  private savedCount = 0;
  /** A checkpoint of this generation is on disk, so a failed run can stop without losing it ({@link suspend}). */
  checkpointed = false;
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
   * Opens a generation that a stopped run left half written, at its last checkpoint: the files are cut back to the
   * checkpoint's length (anything written after it is dropped) and its files list comes back, so the run goes on from
   * there. A checkpoint of another generation or another embedding model is deleted, with its files.
   *
   * @param dir - The knowledge folder.
   * @param id - The base.
   * @param gen - The generation this run writes (the current one plus one).
   * @param vecModel - This run's embedding model (undefined without one).
   * @returns The writer, or undefined when there is nothing to resume (then {@link create} one).
   */
  static async resume(dir: string, id: string, gen: number, vecModel: string | undefined): Promise<IndexWriter | undefined> {
    const part = await readPart(dir, id);
    if (!part) {
      await rm(partPath(dir, id), { force: true }).catch(() => undefined);
      return undefined;
    }
    const drop = async () => {
      await rm(partPath(dir, id), { force: true }).catch(() => undefined);
      if (part.gen !== gen) {
        await rm(idxPath(dir, id, part.gen), { force: true }).catch(() => undefined);
        await rm(vecPath(dir, id, part.gen), { force: true }).catch(() => undefined);
      }
      return undefined;
    };
    if (part.gen !== gen || part.vecModel !== vecModel) return drop();
    const idx = await open(idxPath(dir, id, gen), "r+").catch(() => undefined);
    const vec = idx && (await open(vecPath(dir, id, gen), "r+").catch(() => undefined));
    if (!idx || !vec) {
      await idx?.close().catch(() => undefined);
      return drop();
    }
    try {
      // Shorter than the checkpoint says: it cannot be trusted.
      if ((await idx.stat()).size < part.off || (await vec.stat()).size < part.count * part.dim * 4) throw new Error("short");
      await idx.truncate(part.off);
      await vec.truncate(part.count * part.dim * 4);
    } catch {
      await idx.close().catch(() => undefined);
      await vec.close().catch(() => undefined);
      return drop();
    }
    const w = new IndexWriter(dir, id, gen, idx, vec);
    w.off = part.off;
    w.count = w.savedCount = part.count;
    w.dim = part.dim;
    w.checkpointed = true;
    for (const [k, mtime, size, n, nvec, off, len] of part.files) w.files.set(k, { mtime, size, n, nvec, off, len });
    return w;
  }

  /** Vectors written since the last checkpoint. */
  get sinceCheckpoint(): number {
    return this.count - this.savedCount;
  }

  /**
   * Saves a checkpoint of what is written so far (both files synced to disk first, then the list written to a temporary
   * name and renamed over the old one), so a run that stops can {@link resume} from here.
   *
   * @param vecModel - This run's embedding model.
   */
  async checkpoint(vecModel: string | undefined): Promise<void> {
    await this.idx.datasync();
    await this.vec.datasync();
    const files = [...this.files].map(([k, e]) => [k, e.mtime, e.size, e.n, e.nvec, e.off, e.len] as PartFile["files"][number]);
    const part: PartFile = { v: 2, gen: this.gen, dim: this.dim, count: this.count, off: this.off, ...(vecModel ? { vecModel } : {}), files };
    const tmp = uniqueTmp(partPath(this.dir, this.id));
    await writeFile(tmp, JSON.stringify(part));
    await replaceFile(tmp, partPath(this.dir, this.id));
    this.savedCount = this.count;
    this.checkpointed = true;
  }

  /** Closes the files but keeps them and the checkpoint, for a later run to {@link resume}. */
  async suspend(): Promise<void> {
    await this.idx.close().catch(() => undefined);
    await this.vec.close().catch(() => undefined);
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
      // At explicit places: a resumed generation is opened "r+", where a plain write would start at the file's beginning.
      const bytes = Buffer.from(all.buffer, all.byteOffset, all.byteLength);
      await this.vec.write(bytes, 0, bytes.length, this.count * this.dim * 4);
      this.count += vecs.length;
    }
    const line = Buffer.from(`${JSON.stringify({ k: key, mtime, size, passages: out })}\n`, "utf8");
    await this.idx.write(line, 0, line.length, this.off);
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
    await this.idx.write(line, 0, line.length, this.off);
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
    await rm(partPath(this.dir, this.id), { force: true }).catch(() => undefined);
    return m;
  }

  /** Closes and deletes this generation's files (the run failed; the base keeps its current generation). */
  async abort(): Promise<void> {
    await this.idx.close().catch(() => undefined);
    await this.vec.close().catch(() => undefined);
    await rm(idxPath(this.dir, this.id, this.gen), { force: true }).catch(() => undefined);
    await rm(vecPath(this.dir, this.id, this.gen), { force: true }).catch(() => undefined);
    await rm(partPath(this.dir, this.id), { force: true }).catch(() => undefined);
  }
}

/**
 * Deletes a base's files of other generations, and with `all` every file of the base (old formats too). A file a search
 * still has open is left for the next time (Windows refuses to delete it). The generation a checkpoint names is kept too
 * (a run to resume), unless `all`.
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @param keep - The generation to keep.
 * @param all - Delete everything of the base.
 */
export async function removeOtherGenerations(dir: string, id: string, keep: number, all = false): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  // A checkpointed generation is a run to resume, not a leftover.
  const resumable = all ? undefined : (await readPart(dir, id))?.gen;
  const mine = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(\\d+)\\.(idx|vec)$`);
  for (const n of names) {
    const m = mine.exec(n);
    if (all ? n.startsWith(`${id}.`) : m && Number(m[1]) !== keep && Number(m[1]) !== resumable) await rm(join(dir, n), { force: true }).catch(() => undefined);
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
