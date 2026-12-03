/**
 * The telemetry table (task r-20261203-35): one SQLite row per token-count call, holding the surface that asked,
 * the Anthropic usage fields as they came back, and the counted tokens. It backs "how many tokens did each surface
 * spend on counting/preflight" without a model run: `/v1/messages/count_tokens` is free, but its numbers show how
 * heavy a payload is before it is sent.
 *
 * Writes are best effort — telemetry never breaks a call. `node:sqlite` (built into Node 22.13+) needs no package.
 */

import { DatabaseSync } from "node:sqlite";

/** One telemetry row as {@link TelemetryDb.rows} returns it. */
export interface TelemetryRow {
  id: number;
  /** When it was logged (ms since 1970). */
  at: number;
  /** Who asked: `main` / `helper` / `other` (a chat's model, a helper, anything else) or `api` (the /v1 route). */
  surface: string;
  /** The Anthropic usage fields exactly as the response held them (JSON). */
  usage: Record<string, unknown>;
  /** The counted input tokens (`input_tokens`), or the caller's number. */
  tokens: number;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  surface TEXT NOT NULL,
  usage TEXT NOT NULL,
  tokens INTEGER NOT NULL
)`;

/**
 * The token count inside an Anthropic usage object (`input_tokens`), 0 when absent.
 *
 * @param usage - Usage fields from `count_tokens` or a Messages response.
 * @returns The counted input tokens.
 */
export function countTokensOf(usage: Record<string, unknown>): number {
  return typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
}

/** The telemetry database: a small SQLite file with the {@link SCHEMA} table. */
export class TelemetryDb {
  private readonly db: DatabaseSync;

  /**
   * Opens (or creates) the database and makes sure the `telemetry` table exists.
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
   * Logs one usage reading (best effort: a failed write is ignored, telemetry never breaks a call).
   *
   * @param surface - Who asked: `main`, `helper`, `other` or `api`.
   * @param usage - The Anthropic usage fields, stored as JSON.
   * @param tokens - The token count; defaults to `usage.input_tokens`.
   */
  log(surface: string, usage: Record<string, unknown>, tokens?: number): void {
    try {
      this.db
        .prepare("INSERT INTO telemetry (at, surface, usage, tokens) VALUES (?, ?, ?, ?)")
        .run(this.now(), surface, JSON.stringify(usage), tokens ?? countTokensOf(usage));
    } catch {
      // Best effort.
    }
  }

  /**
   * Logs the result of one `/v1/messages/count_tokens` call — the whole response body as the usage fields.
   *
   * @param surface - Who asked: `main`, `helper`, `other` or `api`.
   * @param usage - The count_tokens response (`{ input_tokens }`, plus any cache fields it sent).
   */
  logCountTokens(surface: string, usage: Record<string, unknown>): void {
    this.log(surface, usage);
  }

  /**
   * The logged rows, newest first.
   *
   * @param surface - Only this surface (all when unset).
   * @returns The rows with their usage parsed back.
   */
  rows(surface?: string): TelemetryRow[] {
    const sql = surface
      ? "SELECT id, at, surface, usage, tokens FROM telemetry WHERE surface = ? ORDER BY id DESC"
      : "SELECT id, at, surface, usage, tokens FROM telemetry ORDER BY id DESC";
    const stmt = this.db.prepare(sql);
    const found = surface ? stmt.all(surface) : stmt.all();
    return (found as Array<{ id: number; at: number; surface: string; usage: string; tokens: number }>).map((r) => ({
      id: r.id,
      at: r.at,
      surface: r.surface,
      usage: JSON.parse(r.usage) as Record<string, unknown>,
      tokens: r.tokens,
    }));
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}
