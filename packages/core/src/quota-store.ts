/**
 * SQLite-backed QuotaState store (task r-20261202-59).
 *
 * Persists the latest quota/rate-limit signal per (provider, endpoint) pair so 429 / RESOURCE_EXHAUSTED /
 * Retry-After / x-ratelimit-* context survives CLI and ACP wrappers that otherwise flatten errors into strings.
 * Uses `node:sqlite` for synchronous, crash-safe writes.
 */

import type { DatabaseSync, StatementSync } from "node:sqlite";

/** Latest quota and raw response for one endpoint. */
export interface QuotaRecord {
  provider: string;
  endpoint: string;
  remaining: number | null;
  resetAt: number | null;
  rawError: string;
}

/** Endpoint observation with optional counters. */
export interface QuotaUpdate {
  provider: string;
  endpoint: string;
  remaining?: number | null;
  resetAt?: number | null;
  rawError: string;
}

/** Storage contract for endpoint observations. */
export interface QuotaStateStore {
  updateQuota(update: QuotaUpdate): void;
  get(provider: string, endpoint: string): QuotaRecord | undefined;
  list(): QuotaRecord[];
  close(): void;
}

const CREATE_SQL = `
CREATE TABLE IF NOT EXISTS endpoint_quota_state (
  provider TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  remaining INTEGER,
  reset_at INTEGER,
  raw_error TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, endpoint)
);
`;

/** SQLite storage keyed by provider and endpoint. */
export class SqliteQuotaStateStore implements QuotaStateStore {
  private readonly upsert: StatementSync;
  private readonly selectOne: StatementSync;
  private readonly selectAll: StatementSync;

  /** Initialize the table in the supplied database. */
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(CREATE_SQL);
    this.upsert = this.db.prepare(
      `INSERT INTO endpoint_quota_state (provider, endpoint, remaining, reset_at, raw_error, updated_at)
       VALUES (@provider, @endpoint, @remaining, @resetAt, @rawError, @updatedAt)
       ON CONFLICT(provider, endpoint) DO UPDATE SET
         remaining=excluded.remaining,
         reset_at=excluded.reset_at,
         raw_error=excluded.raw_error,
         updated_at=excluded.updated_at`,
    );
    this.selectOne = this.db.prepare("SELECT * FROM endpoint_quota_state WHERE provider = ? AND endpoint = ?");
    this.selectAll = this.db.prepare("SELECT * FROM endpoint_quota_state ORDER BY updated_at DESC, rowid DESC");
  }

  /** Replace the observation for the supplied provider and endpoint. */
  updateQuota(update: QuotaUpdate): void {
    this.upsert.run({
      provider: update.provider,
      endpoint: update.endpoint,
      remaining: update.remaining ?? null,
      resetAt: update.resetAt ?? null,
      rawError: update.rawError,
      updatedAt: Date.now(),
    });
  }

  /** Look up the last observation for the supplied key. */
  get(provider: string, endpoint: string): QuotaRecord | undefined {
    const row = this.selectOne.get(provider, endpoint) as Record<string, unknown> | undefined;
    return row ? toRecord(row) : undefined;
  }

  /** Return observations with the most recent first. */
  list(): QuotaRecord[] {
    return (this.selectAll.all() as Array<Record<string, unknown>>).map(toRecord);
  }

  /** Close the supplied database. */
  close(): void {
    this.db.close();
  }
}

function toRecord(row: Record<string, unknown>): QuotaRecord {
  return {
    provider: String(row.provider ?? ""),
    endpoint: String(row.endpoint ?? ""),
    remaining: row.remaining === null || row.remaining === undefined ? null : Number(row.remaining),
    resetAt: row.reset_at === null || row.reset_at === undefined ? null : Number(row.reset_at),
    rawError: String(row.raw_error ?? ""),
  };
}