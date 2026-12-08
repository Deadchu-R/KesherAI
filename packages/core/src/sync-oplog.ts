/**
 * The `sync_oplog` delta sync engine (research topic 5, unified local-first memory): the desktop's SQLite
 * keeps one append-only operation log (`sync_oplog`) of every cross-modal memory change, and phone clients
 * (Android / iOS, which compile `sqlite-vec.c` statically) pull only the delta since their last sequence
 * number over Tailscale / the hub — never a full re-transfer.
 *
 * Vectors are stored and shipped as 1-bit quantized `bit[512]` (512-bit / 64-byte packed bit vectors),
 * the form sqlite-vec's `vec_quantize_binary` + `vec_distance_hamming` work with, so a phone rebuilds its
 * local sqlite-vec index from the same bytes the desktop stored.
 *
 * The store uses `node:sqlite` (built into Node 22.13+, like telemetry-db.ts); a missing module is fine —
 * the route answers that sync is unavailable, and the JSON side never breaks.
 */

import { DatabaseSync } from "node:sqlite";

/** One oplog row as {@link SyncOplog.delta} returns it. */
export interface SyncOplogRow {
  /** Monotonic sequence number (the cursor a phone stores and resumes from). */
  seq: number;
  /** The chunk's id (stable across devices). */
  item_id: string;
  /** `insert`, `update` or `delete`. */
  op: "insert" | "update" | "delete";
  /** When the change happened (ms since 1970). */
  updated_at: number;
  /** Cross-modal kind: `prose`, `code`, `image`, `audio`. */
  kind: string;
  /** The chunk's text (empty for deletes). */
  text: string;
  /** The 1-bit quantized vector as 64 bytes (hex), the sqlite-vec `bit[512]` blob. */
  vector_hex: string;
}

/** What a phone sends when it pulls its next delta. */
export interface DeltaRequest {
  /** The last `seq` the client already has (0 on first sync). */
  since?: number;
  /** Max rows per batch (default 500). */
  limit?: number;
  /** Only this kind (all kinds when unset). */
  kind?: string;
}

/** One delta batch. */
export interface DeltaBatch {
  rows: SyncOplogRow[];
  /** The highest `seq` in the batch — the client's next `since`. */
  upto: number;
  /** True when more rows follow (pull again with `upto`). */
  more: boolean;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_oplog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  op TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  vector BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_oplog_item ON sync_oplog (item_id, seq);
`;

/**
 * Quantizes a float embedding to 1-bit packed `bit[512]`: sign of each of the first 512 dimensions,
 * 64 bytes little-endian per byte order (bit i of byte j = dimension j*8+i). Same layout sqlite-vec's
 * `vec_quantize_binary` produces, so the phone's index matches byte for byte.
 *
 * @param embedding - The float vector (at least 512 dimensions; extras are ignored).
 * @returns The 64-byte packed bit vector.
 */
export function quantizeBit512(embedding: readonly number[]): Uint8Array {
  const out = new Uint8Array(64);
  for (let i = 0; i < 512; i++) {
    if ((embedding[i] ?? 0) >= 0) out[i >> 3]! |= 1 << (i & 7);
  }
  return out;
}

/** The sync_oplog store: the desktop side of the delta sync. */
export class SyncOplog {
  private readonly db: DatabaseSync;

  /**
   * Opens (or creates) the database and makes sure the `sync_oplog` table exists.
   *
   * @param file - The SQLite file's path (`:memory:` for tests).
   * @param now - The clock; injectable for tests.
   */
  constructor(
    file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  /**
   * Appends one change to the oplog (a soft delete is a `delete` row; history is kept, not rewritten).
   *
   * @param item_id - The chunk's stable id.
   * @param op - The operation.
   * @param kind - Cross-modal kind (`prose`, `code`, `image`, `audio`).
   * @param text - The chunk's text (empty for deletes).
   * @param vector - The embedding, quantized to `bit[512]` here (empty for deletes).
   * @returns The row's sequence number.
   */
  append(item_id: string, op: "insert" | "update" | "delete", kind: string, text: string, vector?: readonly number[]): number {
    const blob = op === "delete" ? new Uint8Array(64) : quantizeBit512(vector ?? []);
    const r = this.db
      .prepare("INSERT INTO sync_oplog (item_id, op, updated_at, kind, text, vector) VALUES (?, ?, ?, ?, ?, ?)")
      .run(item_id, op, this.now(), kind, op === "delete" ? "" : text.slice(0, 4000), Buffer.from(blob));
    return Number(r.lastInsertRowid);
  }

  /**
   * The next delta batch for one client: every row after its cursor, oldest first.
   *
   * @param req - The client's cursor (`since`), batch size and optional kind filter.
   * @returns The batch with its `upto` cursor and whether more rows follow.
   */
  delta(req: DeltaRequest = {}): DeltaBatch {
    const since = Math.max(0, Number(req.since ?? 0) || 0);
    const limit = Math.min(2000, Math.max(1, Number(req.limit ?? 500) || 500));
    const rows = (
      req.kind
        ? this.db
            .prepare("SELECT seq, item_id, op, updated_at, kind, text, vector FROM sync_oplog WHERE seq > ? AND kind = ? ORDER BY seq LIMIT ?")
            .all(since, req.kind, limit + 1)
        : this.db
            .prepare("SELECT seq, item_id, op, updated_at, kind, text, vector FROM sync_oplog WHERE seq > ? ORDER BY seq LIMIT ?")
            .all(since, limit + 1)
    ) as Array<{ seq: number; item_id: string; op: string; updated_at: number; kind: string; text: string; vector: Uint8Array }>;
    const more = rows.length > limit;
    const kept = rows.slice(0, limit);
    return {
      rows: kept.map((r) => ({
        seq: r.seq,
        item_id: r.item_id,
        op: r.op as SyncOplogRow["op"],
        updated_at: r.updated_at,
        kind: r.kind,
        text: r.text,
        vector_hex: Buffer.from(r.vector).toString("hex"),
      })),
      upto: kept.length ? kept[kept.length - 1]!.seq : since,
      more,
    };
  }

  /** The head sequence number (what a fresh client will catch up to). */
  head(): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM sync_oplog").get() as { s: number };
    return r.s;
  }

  /** Deletes rows older than a time, so the file stays small (clients behind by more than this re-sync from a snapshot). */
  prune(before: number): void {
    this.db.prepare("DELETE FROM sync_oplog WHERE updated_at < ?").run(before);
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}
