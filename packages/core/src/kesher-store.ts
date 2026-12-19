/**
 * kesher-store (M2): one encrypted local store with hybrid search.
 *
 * The plan names SQLCipher + FTS5 + sqlite-vec. Those native modules are not dependencies yet, so this is
 * the same design on what Node ships today, behind an API that can move to SQLCipher later unchanged:
 * - Encryption: one file, AES-256-GCM per record, key from Argon2id (`node:crypto`) over the passphrase and a
 *   random salt. Nothing is written in plain text; the first record is a key check.
 * - Write-ahead: changes are appended as encrypted records (a log, like a WAL) and replayed on open.
 * - Search: an in-memory `node:sqlite` FTS5 table (bm25) plus a flat cosine vector index (what sqlite-vec's
 *   `vec0` does for this size), merged with Reciprocal Rank Fusion.
 * - Rekey: every live record is written under a new salt and key to a temp file, synced, renamed over the
 *   store, and the old key is wiped from memory. The old key cannot open the new file, and no old-key data is left.
 */
import * as crypto from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

/** One chunk in the store. */
export interface StoreChunk {
  /** Unique id (a new put with the same id replaces it). */
  id: string;
  /** The text, searched with FTS5. */
  text: string;
  /** Optional embedding, searched by cosine similarity. Every vector must have the store's `dim`. */
  vector?: number[] | Float32Array;
  /** Optional small metadata (source, title, ...). */
  meta?: Record<string, unknown>;
}

/** One search hit. */
export interface StoreHit {
  id: string;
  text: string;
  meta?: Record<string, unknown>;
  /** The fused RRF score (higher is better). */
  score: number;
}

/** Argon2id cost. The default is OWASP's minimum (19 MiB, 2 passes). */
export interface KdfParams {
  memory: number;
  passes: number;
  parallelism: number;
}

/** Options for {@link openKesherStore}. */
export interface OpenStoreOptions {
  /** The store file. */
  file: string;
  /** The passphrase. */
  passphrase: string;
  /** The embedding size (vectors of another size are refused). Default 384. */
  dim?: number;
  /** Argon2id cost for a new store or a rekey. */
  kdf?: Partial<KdfParams>;
  /** Loads `node:sqlite` (tests can inject). */
  sqlite?: () => Promise<{ DatabaseSync: typeof DatabaseSync }>;
}

const MAGIC = Buffer.from("KSTORE1\n", "ascii");
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + SALT_LEN + 12;
const CHECK = "kesher-store key check";
const DEFAULT_KDF: KdfParams = { memory: 19456, passes: 2, parallelism: 1 };

type Argon2Sync = (algorithm: "argon2id", params: { message: string | Buffer; nonce: Buffer; parallelism: number; tagLength: number; memory: number; passes: number }) => Buffer;

/** Derives a 32-byte key with Argon2id. */
export function deriveKey(passphrase: string, salt: Buffer, kdf: KdfParams): Buffer {
  const argon2Sync = (crypto as unknown as { argon2Sync?: Argon2Sync }).argon2Sync;
  if (!argon2Sync) throw new Error("kesher-store needs Node 24.7+ (crypto.argon2Sync)");
  return argon2Sync("argon2id", { message: passphrase, nonce: salt, parallelism: kdf.parallelism, tagLength: 32, memory: kdf.memory, passes: kdf.passes });
}

function header(salt: Buffer, kdf: KdfParams): Buffer {
  const params = Buffer.alloc(12);
  params.writeUInt32LE(kdf.memory, 0);
  params.writeUInt32LE(kdf.passes, 4);
  params.writeUInt32LE(kdf.parallelism, 8);
  return Buffer.concat([MAGIC, salt, params]);
}

function sealRecord(key: Buffer, plain: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(body.length, 0);
  return Buffer.concat([len, iv, body, cipher.getAuthTag()]);
}

function openRecord(key: Buffer, buf: Buffer, at: number): { plain: Buffer; next: number } {
  const len = buf.readUInt32LE(at);
  const iv = buf.subarray(at + 4, at + 4 + IV_LEN);
  const start = at + 4 + IV_LEN;
  const end = start + len;
  if (end + TAG_LEN > buf.length) throw new Error("kesher-store: truncated record");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(buf.subarray(end, end + TAG_LEN));
  const plain = Buffer.concat([decipher.update(buf.subarray(start, end)), decipher.final()]);
  return { plain, next: end + TAG_LEN };
}

type LogRecord = { op: "put"; id: string; text: string; vector?: number[]; meta?: Record<string, unknown> } | { op: "del"; id: string };

/** Splits a free-text query into a safe FTS5 OR query of quoted terms. */
export function ftsQuery(query: string): string {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(terms)].slice(0, 16).map((t) => `"${t}"`).join(" OR ");
}

/** The open store. */
export class KesherStore {
  private key: Buffer;
  private fd: number;
  private readonly vectors = new Map<string, Float32Array>();
  private readonly rows = new Map<string, { text: string; meta?: Record<string, unknown>; rowid: number }>();
  private nextRowid = 1;
  private closed = false;

  private constructor(
    private readonly file: string,
    private readonly db: DatabaseSync,
    private readonly dim: number,
    private kdf: KdfParams,
    key: Buffer,
  ) {
    this.key = key;
    this.fd = openSync(file, "a");
  }

  /** Opens (or creates) the store. A wrong passphrase throws. */
  static async open(opts: OpenStoreOptions): Promise<KesherStore> {
    const mod = await (opts.sqlite ?? (() => import("node:sqlite")))();
    const kdfWanted: KdfParams = { ...DEFAULT_KDF, ...opts.kdf };
    const dim = opts.dim ?? 384;
    let key: Buffer;
    let kdf = kdfWanted;
    let records: LogRecord[] = [];
    if (!existsSync(opts.file)) {
      const salt = crypto.randomBytes(SALT_LEN);
      key = deriveKey(opts.passphrase, salt, kdf);
      writeStoreFile(opts.file, header(salt, kdf), key, []);
    } else {
      const buf = readFileSync(opts.file);
      if (buf.length < HEADER_LEN || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("kesher-store: not a store file");
      const salt = buf.subarray(MAGIC.length, MAGIC.length + SALT_LEN);
      const p = MAGIC.length + SALT_LEN;
      kdf = { memory: buf.readUInt32LE(p), passes: buf.readUInt32LE(p + 4), parallelism: buf.readUInt32LE(p + 8) };
      key = deriveKey(opts.passphrase, Buffer.from(salt), kdf);
      let at = HEADER_LEN;
      try {
        const first = openRecord(key, buf, at);
        if (first.plain.toString("utf8") !== CHECK) throw new Error("bad check");
        at = first.next;
      } catch {
        key.fill(0);
        throw new Error("kesher-store: wrong passphrase");
      }
      while (at + 4 + IV_LEN + TAG_LEN <= buf.length) {
        const rec = openRecord(key, buf, at);
        records.push(JSON.parse(rec.plain.toString("utf8")) as LogRecord);
        at = rec.next;
      }
    }
    const db = new mod.DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE chunks USING fts5(text, tokenize = 'unicode61 remove_diacritics 2')");
    const store = new KesherStore(opts.file, db, dim, kdf, key);
    store.applyAll(records);
    records = [];
    return store;
  }

  /** How many chunks are stored. */
  get size(): number {
    return this.rows.size;
  }

  /** Adds or replaces chunks (one encrypted append for the whole batch). */
  put(chunks: StoreChunk[]): void {
    this.assertOpen();
    const recs: LogRecord[] = chunks.map((c) => {
      if (c.vector && c.vector.length !== this.dim) throw new Error(`kesher-store: vector size ${c.vector.length}, expected ${this.dim}`);
      return { op: "put", id: c.id, text: c.text, vector: c.vector ? Array.from(c.vector) : undefined, meta: c.meta };
    });
    this.append(recs);
    this.applyAll(recs);
  }

  /** Removes chunks by id. */
  delete(ids: string[]): void {
    this.assertOpen();
    const recs: LogRecord[] = ids.map((id) => ({ op: "del", id }));
    this.append(recs);
    this.applyAll(recs);
  }

  /** Reads one chunk. */
  get(id: string): StoreChunk | undefined {
    const row = this.rows.get(id);
    if (!row) return undefined;
    const v = this.vectors.get(id);
    return { id, text: row.text, meta: row.meta, vector: v ? Array.from(v) : undefined };
  }

  /**
   * Hybrid search: FTS5 bm25 over the text and cosine over the vectors, fused with RRF (k = 60).
   * Either part may be missing (no query text, or no vector).
   */
  search(query: string, opts: { vector?: number[] | Float32Array; limit?: number } = {}): StoreHit[] {
    this.assertOpen();
    const limit = opts.limit ?? 10;
    const pool = Math.max(limit * 4, 20);
    const scores = new Map<string, number>();
    const add = (ids: string[]): void => ids.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + i + 1)));
    const fts = ftsQuery(query);
    if (fts) {
      const hits = this.db.prepare("SELECT rowid FROM chunks WHERE chunks MATCH ? ORDER BY bm25(chunks) LIMIT ?").all(fts, pool) as Array<{ rowid: number }>;
      add(hits.map((h) => this.idByRowid.get(Number(h.rowid))).filter((id): id is string => !!id));
    }
    if (opts.vector) add(this.nearest(opts.vector, pool));
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id, score]) => {
        const row = this.rows.get(id)!;
        return { id, text: row.text, meta: row.meta, score };
      });
  }

  /**
   * Changes the passphrase: writes every live chunk under a new salt and key to a temp file, syncs it, renames
   * it over the store (so the old-key records are gone, not just unreachable) and wipes the old key.
   */
  rekey(newPassphrase: string, kdf: Partial<KdfParams> = {}): void {
    this.assertOpen();
    const nextKdf: KdfParams = { ...this.kdf, ...kdf };
    const salt = crypto.randomBytes(SALT_LEN);
    const newKey = deriveKey(newPassphrase, salt, nextKdf);
    const live: LogRecord[] = [...this.rows.entries()].map(([id, row]) => {
      const v = this.vectors.get(id);
      return { op: "put", id, text: row.text, vector: v ? Array.from(v) : undefined, meta: row.meta };
    });
    closeSync(this.fd);
    writeStoreFile(this.file, header(salt, nextKdf), newKey, live);
    this.key.fill(0);
    this.key = newKey;
    this.kdf = nextKdf;
    this.fd = openSync(this.file, "a");
  }

  /** Closes the store and wipes the key from memory. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.fd);
    this.key.fill(0);
    this.db.close();
  }

  private readonly idByRowid = new Map<number, string>();
  private ins?: ReturnType<DatabaseSync["prepare"]>;
  private del?: ReturnType<DatabaseSync["prepare"]>;

  private applyAll(recs: LogRecord[]): void {
    this.ins ??= this.db.prepare("INSERT INTO chunks(rowid, text) VALUES (?, ?)");
    this.del ??= this.db.prepare("DELETE FROM chunks WHERE rowid = ?");
    this.db.exec("BEGIN");
    try {
      for (const r of recs) {
        const old = this.rows.get(r.id);
        if (old) {
          this.del.run(old.rowid);
          this.idByRowid.delete(old.rowid);
          this.rows.delete(r.id);
          this.vectors.delete(r.id);
        }
        if (r.op === "del") continue;
        const rowid = this.nextRowid++;
        this.ins.run(rowid, r.text);
        this.idByRowid.set(rowid, r.id);
        this.rows.set(r.id, { text: r.text, meta: r.meta, rowid });
        if (r.vector) this.vectors.set(r.id, normalize(Float32Array.from(r.vector)));
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private append(recs: LogRecord[]): void {
    const parts = recs.map((r) => sealRecord(this.key, Buffer.from(JSON.stringify(r), "utf8")));
    writeSync(this.fd, Buffer.concat(parts));
    fsyncSync(this.fd);
  }

  private nearest(vector: number[] | Float32Array, k: number): string[] {
    if (vector.length !== this.dim) throw new Error(`kesher-store: vector size ${vector.length}, expected ${this.dim}`);
    const q = normalize(Float32Array.from(vector));
    const n = q.length;
    // Top-k kept sorted (best first) by insertion; k is small, so this beats a heap.
    const top: Array<{ id: string; s: number }> = [];
    let floor = -Infinity;
    for (const [id, v] of this.vectors) {
      let s = 0;
      for (let i = 0; i < n; i++) s += q[i]! * v[i]!;
      if (top.length >= k && s <= floor) continue;
      let at = top.length;
      while (at > 0 && top[at - 1]!.s < s) at--;
      top.splice(at, 0, { id, s });
      if (top.length > k) top.pop();
      if (top.length >= k) floor = top[top.length - 1]!.s;
    }
    return top.map((t) => t.id);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("kesher-store: closed");
  }
}

function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return v;
}

/** Writes a whole store file atomically: temp file, fsync, rename. */
function writeStoreFile(file: string, head: Buffer, key: Buffer, recs: LogRecord[]): void {
  const tmp = `${file}.rekey-tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, head);
    writeSync(fd, sealRecord(key, Buffer.from(CHECK, "utf8")));
    const batch = 1000;
    for (let i = 0; i < recs.length; i += batch) {
      writeSync(fd, Buffer.concat(recs.slice(i, i + batch).map((r) => sealRecord(key, Buffer.from(JSON.stringify(r), "utf8")))));
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/** Opens (or creates) a kesher-store. */
export function openKesherStore(opts: OpenStoreOptions): Promise<KesherStore> {
  return KesherStore.open(opts);
}
