/**
 * Idempotent mutation outbox backed by SQLite in WAL mode.
 *
 * Each local write is appended as a row keyed by `(device_id, hlc)` before the change is applied to the authoritative
 * store. The sync loop drains rows in HLC order, sends them to the peer, and deletes only after the peer acknowledged
 * receipt. Because the key includes the HLC, re-inserting the same mutation (crash between append and ack) is a no-op:
 * the outbox is idempotent and safe to replay.
 *
 * This module does not import a concrete SQLite driver. It takes a {@link SqliteDriver} so the same code runs on Node
 * (better-sqlite3), in the phone's WebView (sqlite-wasm) and in tests (an in-memory stub). The caller opens the
 * connection with `journal_mode=WAL` and `busy_timeout` set; this module issues only plain statements.
 */

import { compareHlc, hlcFromString, hlcToString, type Hlc, type HlcClock } from "./hlc.js";

export interface MutationRow {
  /** The device that produced the mutation. */
  readonly deviceId: number;
  /** When the mutation happened (HLC wire form in storage). */
  readonly hlc: Hlc;
  /** Opaque payload the receiver knows how to apply. JSON text in practice. */
  readonly payload: string;
  /** Optional idempotency key supplied by the caller; when set, duplicates on this key are also dropped. */
  readonly idemKey: string | null;
}

/** Minimal synchronous SQLite surface the outbox needs. Keep it tiny so every binding fits. */
export interface SqliteDriver {
  exec(sql: string): void;
  run(sql: string, params?: unknown[]): void;
  get<T = unknown>(sql: string, params?: unknown[]): T | undefined;
  all<T = unknown>(sql: string, params?: unknown[]): T[];
}

export interface MutationOutboxDeps {
 /** The SQLite connection, already in WAL mode. */
 db: SqliteDriver;
 /** This device's id (matches the HLC clock's device id). */
 deviceId: number;
 /**
 * Optional HLC clock for this device. When supplied, {@link MutationOutbox.append} can mint its own timestamp via
 * {@link HlcClock.tick}, guaranteeing a unique, monotonically increasing HLC per mutation without the caller
 * managing the clock. When omitted, the caller must supply an explicit HLC.
 */
 clock?: HlcClock;
}

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS mutation_outbox (
  device_id INTEGER NOT NULL,
  hlc       TEXT    NOT NULL,
  payload   TEXT    NOT NULL,
  idem_key  TEXT,
  PRIMARY KEY (device_id, hlc)
);
CREATE INDEX IF NOT EXISTS mutation_outbox_order ON mutation_outbox (device_id, hlc);
CREATE UNIQUE INDEX IF NOT EXISTS mutation_outbox_idem ON mutation_outbox (idem_key) WHERE idem_key IS NOT NULL;
`;

export class MutationOutbox {
 private readonly db: SqliteDriver;
 private readonly deviceId: number;
 private readonly clock?: HlcClock;

 constructor(deps: MutationOutboxDeps) {
 this.db = deps.db;
 this.deviceId = deps.deviceId;
 this.clock = deps.clock;
 this.db.exec(TABLE_SQL);
 }

 /**
 * Append a mutation. When called without an HLC and a clock was supplied at construction, the outbox mints one
 * via {@link HlcClock.tick}, guaranteeing a unique, monotonically increasing timestamp per mutation. Returns true
 * when the row was inserted, false when it was already present (same HLC or same non-null idemKey). Never throws
 * on duplicate.
 */
 append(payload: string, idemKey?: string): boolean;
 append(hlc: Hlc, payload: string, idemKey?: string): boolean;
 append(first: Hlc | string, second?: string, third?: string): boolean {
 let hlc: Hlc;
 let payload: string;
 let idemKey: string | undefined;
 if (typeof first === "string") {
 if (!this.clock) {
 throw new Error("outbox: append() without an HLC requires a clock in the constructor");
 }
 hlc = this.clock.tick();
 payload = first;
 idemKey = second;
 } else {
 hlc = first;
 payload = second!;
 idemKey = third;
 }
 if (hlc.deviceId !== this.deviceId) {
 throw new Error(`outbox: refusing to append a foreign HLC (device ${hlc.deviceId} != ${this.deviceId})`);
 }
    const hlcText = hlcToString(hlc);
    try {
      this.db.run(
        `INSERT OR IGNORE INTO mutation_outbox (device_id, hlc, payload, idem_key) VALUES (?, ?, ?, ?)`,
        [this.deviceId, hlcText, payload, idemKey ?? null],
      );
    } catch (e) {
      // Some drivers throw on constraint violation despite INSERT OR IGNORE. Treat as duplicate.
      if (isConstraintError(e)) return false;
      throw e;
    }
    const row = this.db.get<{ hlc: string }>(
      `SELECT hlc FROM mutation_outbox WHERE device_id = ? AND hlc = ? LIMIT 1`,
      [this.deviceId, hlcText],
    );
    return row?.hlc === hlcText;
  }

  /** Read up to `limit` pending mutations in deterministic HLC order. */
  drain(limit: number): MutationRow[] {
    if (!Number.isInteger(limit) || limit <= 0) return [];
    const rows = this.db.all<{ device_id: number; hlc: string; payload: string; idem_key: string | null }>(
      `SELECT device_id, hlc, payload, idem_key FROM mutation_outbox ORDER BY device_id, hlc LIMIT ?`,
      [limit],
    );
    const out: MutationRow[] = [];
    for (const r of rows) {
      const hlc = hlcFromString(r.hlc);
      if (!hlc) continue; // corrupt row: skip, never crash the sync loop
      out.push({ deviceId: r.device_id, hlc, payload: r.payload, idemKey: r.idem_key });
    }
    return out.sort((a, b) => compareHlc(a.hlc, b.hlc));
  }

  /** Acknowledge that the peer applied these mutations; removes them from the outbox. */
  acknowledge(hlcs: readonly Hlc[]): number {
    if (hlcs.length === 0) return 0;
    let removed = 0;
    for (const h of hlcs) {
      if (h.deviceId !== this.deviceId) continue;
      try {
        this.db.run(`DELETE FROM mutation_outbox WHERE device_id = ? AND hlc = ?`, [this.deviceId, hlcToString(h)]);
        removed++;
      } catch {
        // best-effort: a missing row is fine (already acked)
      }
    }
    return removed;
  }

  /** Number of rows currently waiting. Useful for health checks and tests. */
  size(): number {
    const row = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM mutation_outbox`);
    return row?.n ?? 0;
  }
}

function isConstraintError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const msg = e.message.toLowerCase();
  return msg.includes("unique") || msg.includes("constraint") || msg.includes("duplicate");
}