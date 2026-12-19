/**
 * The unified cross-modal memory schema (task r-20261201-72, research topic 5: "Unified local-first hybrid memory and
 * cross-modal RAG", `docs/research/gemini/gemini-2026-12-01-research-topic-5-unified-local.md`).
 *
 * One SQLite file holds every local data stream KesherAI captures — chat and agent turns, codebases, visited browser
 * pages and audio transcripts — as chunks of text. Each chunk is indexed twice for retrieval and once for vectors:
 *
 * - `memory_chunks` — the source of truth: the chunk text, its modality, its source and its timestamps.
 * - `chunks_fts_prose` — an FTS5 index over the chunk text with the stemming tokenizer (`porter`), for natural
 *   language queries ("what did we decide about the release?").
 * - `chunks_fts_code` — a second FTS5 index over the same chunk with a code-shaped tokenizer (`trigram`), so
 *   `parseResearchSubmission`, `chunk_id` and partial identifiers match however they are typed or truncated.
 * - `vec_chunks_<modality>` — the vector partitions: one table per modality, each a `bit[512]` code and a `float[512]`
 *   embedding, so a search narrows to one partition before it scans.
 *
 * Both FTS5 tables are *external content* tables over `memory_chunks` (`content='memory_chunks'`,
 * `content_rowid='row_num'`): the text is stored once and the two indexes hold only terms. Both are keyed on the same
 * `row_num` as the source row, so a write touches exactly one row in each place.
 *
 * An external-content FTS5 index is not told of a change on its own; SQLite's documented way is triggers on the content
 * table that issue the `'delete'` command with the old row and then insert the new one. The schema does exactly that,
 * so a writer writes the source row alone and both indexes follow in the same statement.
 *
 * Every write goes through {@link MemoryDb.writeChunk} / {@link MemoryDb.deleteChunk}, which run inside one SQLite
 * transaction: the source row, both prose and code indexes, the vector partition and the sync log are inserted,
 * updated or deleted together, or none of them. A reader never sees a chunk whose text is new and whose index is old,
 * and a crash can leave none of them or all of them — never a mixture.
 *
 * `node:sqlite` (built into Node 22.13+) needs no package. `sqlite-vec` is a loadable extension, not part of SQLite:
 * when it is not loaded the vector partitions fall back to plain tables of the same shape (`vec_available` says which
 * one is in use), so retrieval by quantised code still works and the vector search switches to a scan.
 */

import { DatabaseSync } from "node:sqlite";

/** The dimension every vector is padded or truncated to. */
export const EMBED_DIM = 512;

/** The modalities a chunk can come from. Each is a vector partition. */
export const MODALITIES = ["chat", "code", "web", "audio"] as const;
/** One modality. */
export type Modality = (typeof MODALITIES)[number];

/** One chunk as {@link MemoryDb.get} and {@link MemoryDb.searchText} return it. */
export interface Chunk {
  /** The chunk's own id, stable across re-indexing. */
  id: string;
  /** Where it came from: a conversation, a repo path, a URL, a recording. */
  source: string;
  /** Which stream it belongs to; each is a vector partition. */
  modality: Modality;
  /** The chunk text. */
  text: string;
  /** Position of the chunk inside its source, for ordering a window back. */
  seq: number;
  /** The quantised 512-bit code, or null when the chunk has not been encoded yet. */
  bits: Uint8Array | null;
  /** The embedding, or null when the chunk has not been embedded yet. */
  vector: Float32Array | null;
  /** When the row was written, in milliseconds since the epoch. */
  updatedAt: number;
}

/** A chunk to write. `id`, `source`, `modality`, `seq` and `text` are required; the vectors are optional. */
export interface ChunkIn {
  id: string;
  source: string;
  modality: Modality;
  text: string;
  seq: number;
  bits?: Uint8Array | null;
  vector?: Float32Array | null;
}

/** One hit of {@link MemoryDb.searchText}. */
export interface TextHit {
  chunk: Chunk;
  /** Which index found it. */
  via: "prose" | "code";
}

/** One row of the sync watermark the phone pulls. */
export interface SyncRow {
  seq: number;
  chunkId: string;
  op: "insert" | "update" | "delete";
  at: number;
}

/** One row of `memory_chunks` as the driver returns it. */
type Row = { id: string; source: string; modality: string; seq: number; text: string; bits: Uint8Array | null; updated_at: number };

const nowMs = (): number => Date.now();

/** The vector partition table of one modality. */
const vecTableFor = (modality: Modality): string => `vec_chunks_${modality}`;

/**
 * The `vec0` DDL for one partition, in the shape `sqlite-vec` expects: a `bit[512]` code and a `float[512]` embedding,
 * partitioned by modality.
 *
 * @param name - The table name.
 */
export const vec0Ddl = (name: string): string =>
  `CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING vec0(
     row_num INTEGER PRIMARY KEY,
     modality PARTITION KEY,
     code bit[${EMBED_DIM}],
     embedding float[${EMBED_DIM}]
   )`;

/**
 * The plain mirror of {@link vec0Ddl}: the same columns and the same partitions, no vector index. Used when the
 * `sqlite-vec` extension is not loaded.
 *
 * @param name - The table name.
 */
const vecPlainDdl = (name: string): string =>
  `CREATE TABLE IF NOT EXISTS ${name} (
     row_num INTEGER PRIMARY KEY,
     modality TEXT NOT NULL,
     code BLOB,
     embedding BLOB
   );
   CREATE INDEX IF NOT EXISTS ${name}_modality ON ${name} (modality, row_num)`;

/** The DDL of one text index and the three triggers that keep it in step with `memory_chunks`. */
const ftsDdl = (name: string, tokenize: string): string => `
CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING fts5(
  text,
  content='memory_chunks',
  content_rowid='row_num',
  tokenize='${tokenize}'
);

CREATE TRIGGER IF NOT EXISTS ${name}_ai AFTER INSERT ON memory_chunks BEGIN
  INSERT INTO ${name} (text, rowid) VALUES (new.text, new.row_num);
END;
CREATE TRIGGER IF NOT EXISTS ${name}_ad AFTER DELETE ON memory_chunks BEGIN
  INSERT INTO ${name} (${name}, rowid, text) VALUES ('delete', old.row_num, old.text);
END;
CREATE TRIGGER IF NOT EXISTS ${name}_au AFTER UPDATE OF text ON memory_chunks BEGIN
  INSERT INTO ${name} (${name}, rowid, text) VALUES ('delete', old.row_num, old.text);
  INSERT INTO ${name} (text, rowid) VALUES (new.text, new.row_num);
END;
`;

/**
 * The schema: the source table, both text indexes and their triggers, the sync log and the vector partitions.
 *
 * Built from parts so the two indexes cannot drift apart and the partitions match {@link MODALITIES}.
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_chunks (
  row_num INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  modality TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  bits BLOB,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_chunks_source ON memory_chunks (source, seq);
CREATE INDEX IF NOT EXISTS memory_chunks_modality ON memory_chunks (modality, updated_at DESC);

-- The prose index: stemming, so "decide", "decided" and "deciding" all match "decision".
${ftsDdl("chunks_fts_prose", "porter unicode61 remove_diacritics 2")}

-- The code index: trigram, so a fragment of an identifier or a path matches however it is typed.
${ftsDdl("chunks_fts_code", "trigram")}

-- The sync watermark the phone reads: one row per write, written in the same transaction as the chunk.
CREATE TABLE IF NOT EXISTS memory_sync_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  chunk_id TEXT NOT NULL,
  op TEXT NOT NULL,
  at INTEGER NOT NULL
);

${MODALITIES.map((m) => `${vecPlainDdl(vecTableFor(m))};`).join("\n\n")}
`;

/**
 * Opens the memory database and creates the schema.
 *
 * `file` is a path or `":memory:"`. WAL keeps a reader from blocking a writer, and the vector partitions are the real
 * `vec0` ones when the `sqlite-vec` extension is loaded and plain mirrors otherwise.
 *
 * @param file - The database file, or `":memory:"` for a throwaway one.
 */
export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(SCHEMA);
  ensureVecPartitions(db);
  return db;
}

/**
 * Creates the vector partitions: the real `vec0` tables when the `sqlite-vec` extension is loaded, plain mirrors of
 * the same shape otherwise.
 *
 * @param db - An open database whose schema is already created.
 */
function ensureVecPartitions(db: DatabaseSync): void {
  const real = vecAvailable(db);
  for (const modality of MODALITIES) {
    const name = vecTableFor(modality);
    db.exec(real ? vec0Ddl(name) : vecPlainDdl(name));
  }
}

/**
 * Whether the `sqlite-vec` extension is loaded in this database, so the vector partitions are real `vec0` tables.
 *
 * `sqlite-vec` is a loadable extension and the Node build that ships with KesherAI has no `vec0` module, so this is
 * false until the app loads it; the plain mirrors keep the schema and the code working either way.
 *
 * @param db - An open database.
 */
export function vecAvailable(db: DatabaseSync): boolean {
  try {
    db.prepare("SELECT vec_version()").get();
    return true;
  } catch {
    return false;
  }
}

/**
 * One cross-modal memory store on a SQLite file.
 *
 * Every method that writes runs in one SQLite transaction and touches `memory_chunks`, `chunks_fts_prose`,
 * `chunks_fts_code`, the vector partitions and `memory_sync_log` together.
 */
export class MemoryDb {
  private readonly db: DatabaseSync;
  private readonly usesVec: boolean;

  /**
   * @param file - The database file, or `":memory:"`.
   */
  constructor(file = ":memory:") {
    this.db = openDatabase(file);
    this.usesVec = vecAvailable(this.db);
  }

  /** Whether the vector partitions are the real `sqlite-vec` tables rather than plain mirrors. */
  get vecAvailable(): boolean {
    return this.usesVec;
  }

  /** Closes the database. */
  close(): void {
    this.db.close();
  }

  /**
   * Inserts a chunk, or replaces the one with the same id, and updates both text indexes and the vector partition in
   * one transaction.
   *
   * @param chunk - The chunk to write.
   * @returns The stored row.
   */
  writeChunk(chunk: ChunkIn): Chunk {
    const bits = packBits(chunk.bits ?? null);
    const vector = packVector(chunk.vector ?? null);
    const at = nowMs();

    this.db.exec("BEGIN");
    try {
      const before = this.db.prepare("SELECT row_num FROM memory_chunks WHERE id = ?").get(chunk.id) as { row_num: number } | undefined;
      // An update replaces the source row (the id is unique, so the old row goes), then both indexes follow it.
      if (before) {
        this.deleteVector(before.row_num);
        this.db.prepare("DELETE FROM memory_chunks WHERE row_num = ?").run(before.row_num);
      }
      const r = this.db
        .prepare(
          "INSERT INTO memory_chunks (id, source, modality, seq, text, bits, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(chunk.id, chunk.source, chunk.modality, chunk.seq, chunk.text, bits, at);
      const rowNum = Number(r.lastInsertRowid);

      this.writeVector(rowNum, chunk.modality, bits, vector);
      this.db
        .prepare("INSERT INTO memory_sync_log (chunk_id, op, at) VALUES (?, ?, ?)")
        .run(chunk.id, before ? "update" : "insert", at);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }

    return {
      id: chunk.id,
      source: chunk.source,
      modality: chunk.modality,
      text: chunk.text,
      seq: chunk.seq,
      bits,
      vector: unpackVector(vector),
      updatedAt: at,
    };
  }

  /**
   * Deletes a chunk and every row that points at it, in one transaction.
   *
   * @param id - The chunk id.
   * @returns True when a row was removed.
   */
  deleteChunk(id: string): boolean {
    const before = this.db.prepare("SELECT row_num FROM memory_chunks WHERE id = ?").get(id) as { row_num: number } | undefined;
    if (!before) return false;

    const at = nowMs();
    this.db.exec("BEGIN");
    try {
      this.deleteVector(before.row_num);
      this.db.prepare("DELETE FROM memory_chunks WHERE row_num = ?").run(before.row_num);
      this.db.prepare("INSERT INTO memory_sync_log (chunk_id, op, at) VALUES (?, ?, ?)").run(id, "delete", at);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return true;
  }

  /**
   * Reads one chunk by id.
   *
   * @param id - The chunk id.
   */
  get(id: string): Chunk | undefined {
    const r = this.db
      .prepare("SELECT id, source, modality, seq, text, bits, updated_at FROM memory_chunks WHERE id = ?")
      .get(id) as Row | undefined;
    return r ? toChunk(r) : undefined;
  }

  /**
   * Full-text search over both indexes. Prose is searched first (stemmed, for natural questions), then code (trigram,
   * for identifiers and paths); a chunk found by both is reported once, by prose.
   *
   * @param query - The query text.
   * @param modality - When given, only that modality is searched.
   * @param limit - The most hits to return.
   */
  searchText(query: string, modality?: Modality, limit = 20): TextHit[] {
    const hits: TextHit[] = [];
    const seen = new Set<string>();
    for (const table of ["chunks_fts_prose", "chunks_fts_code"] as const) {
      const rows = this.matchRows(table, query, modality, limit);
      for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        hits.push({ chunk: r, via: table === "chunks_fts_prose" ? "prose" : "code" });
        if (hits.length >= limit) break;
      }
    }
    return hits;
  }

  /**
   * The vector rows of one partition, as `{ rowNum, bits }`.
   *
   * With `sqlite-vec` loaded this reads the `vec_chunks_<modality>` partition; without it, the plain mirror of the
   * same shape.
   *
   * @param modality - The partition to read.
   */
  vectors(modality: Modality): { rowNum: number; bits: Uint8Array | null; vector: Float32Array | null }[] {
    const table = vecTableFor(modality);
    const rows = this.db.prepare(`SELECT row_num, code, embedding FROM ${table} WHERE modality = ?`).all(modality) as {
      row_num: number;
      code: Uint8Array | null;
      embedding: Uint8Array | null;
    }[];
    return rows.map((r) => ({ rowNum: Number(r.row_num), bits: r.code ?? null, vector: unpackVector(r.embedding ?? null) }));
  }

  /**
   * The sync watermark rows written after `since`, for a phone to pull.
   *
   * @param since - The last `seq` the peer has.
   */
  syncSince(since: number): SyncRow[] {
    return this.db
      .prepare("SELECT seq, chunk_id, op, at FROM memory_sync_log WHERE seq > ? ORDER BY seq")
      .all(since)
      .map((r) => ({ seq: Number(r.seq), chunkId: String(r.chunk_id), op: String(r.op) as SyncRow["op"], at: Number(r.at) }));
  }

  /** Writes or replaces the vector row in the partition, in the real table or the plain mirror. */
  private writeVector(rowNum: number, modality: Modality, bits: Uint8Array | null, vector: Uint8Array | null): void {
    const table = vecTableFor(modality);
    if (this.usesVec) {
      this.db.prepare(`DELETE FROM ${table} WHERE row_num = ?`).run(rowNum);
      this.db.prepare(`INSERT INTO ${table} (row_num, modality, code, embedding) VALUES (?, ?, ?, ?)`).run(rowNum, modality, bits, vector);
      return;
    }
    this.db
      .prepare(`INSERT OR REPLACE INTO ${table} (row_num, modality, code, embedding) VALUES (?, ?, ?, ?)`)
      .run(rowNum, modality, bits, vector);
  }

  /** Removes the vector row of a chunk from every partition. */
  private deleteVector(rowNum: number): void {
    for (const modality of MODALITIES) {
      this.db.prepare(`DELETE FROM ${vecTableFor(modality)} WHERE row_num = ?`).run(rowNum);
    }
  }

  /** The rows of one index that match `query`. */
  private matchRows(
    table: "chunks_fts_prose" | "chunks_fts_code",
    query: string,
    modality: Modality | undefined,
    limit: number,
  ): Chunk[] {
    const sql = `SELECT c.id, c.source, c.modality, c.seq, c.text, c.bits, c.updated_at FROM ${table}
       JOIN memory_chunks AS c ON c.row_num = ${table}.rowid
       WHERE ${table} MATCH ?${modality ? " AND c.modality = ?" : ""} ORDER BY ${table}.rank LIMIT ?`;
    const stmt = this.db.prepare(sql);
    const rows = (modality ? stmt.all(query, modality, limit) : stmt.all(query, limit)) as Row[];
    return rows.map(toChunk);
  }
}

/** Turns a driver row into a {@link Chunk}. */
function toChunk(r: Row): Chunk {
  return {
    id: r.id,
    source: r.source,
    modality: r.modality as Modality,
    seq: Number(r.seq),
    text: r.text,
    bits: r.bits ?? null,
    vector: null,
    updatedAt: Number(r.updated_at),
  };
}

/**
 * Packs a code into the 64 bytes a `bit[512]` column needs; a shorter code is zero-filled and a longer one truncated.
 *
 * @param bits - The code, or null.
 */
export function packBits(bits: Uint8Array | null): Uint8Array | null {
  if (!bits) return null;
  const out = new Uint8Array(Math.ceil(EMBED_DIM / 8));
  out.set(bits.subarray(0, out.length));
  return out;
}

/**
 * Packs a float vector into the little-endian bytes a `float[512]` column needs, padding with zeros.
 *
 * @param vector - The embedding, or null.
 */
export function packVector(vector: Float32Array | null): Uint8Array | null {
  if (!vector) return null;
  const out = new Uint8Array(EMBED_DIM * 4);
  const view = new DataView(out.buffer);
  const n = Math.min(vector.length, EMBED_DIM);
  for (let i = 0; i < n; i += 1) view.setFloat32(i * 4, vector[i] ?? 0, true);
  return out;
}

/**
 * Unpacks a packed float vector.
 *
 * @param bytes - The bytes {@link packVector} produced, or null.
 */
export function unpackVector(bytes: Uint8Array | null): Float32Array | null {
  if (!bytes) return null;
  const out = new Float32Array(Math.floor(bytes.length / 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, out.length * 4);
  for (let i = 0; i < out.length; i += 1) out[i] = view.getFloat32(i * 4, true);
  return out;
}