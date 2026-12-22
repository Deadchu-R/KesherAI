/**
 * The telemetry database (task r-20261203-35): one small SQLite table.
 * - `telemetry`: one row per token-count call, holding the surface that asked, the Anthropic usage
 *   fields as they came back, and the counted tokens. It backs "how many tokens did each surface spend on
 *   counting/preflight" without a model run: `/v1/messages/count_tokens` is free, but its numbers show how heavy a
 *   payload is before it is sent.
 *
 * Slice runs (task r-20261203-24): one row per attempt of one slice of a split coding task — the model that ran it,
 * which try it was, whether it passed, and whether it was free or what it cost — are logged by TelemetrySlices
 * (routes/telemetry-slices.ts), which reports per-model pass rate, retry counts and cost/free usage.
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

  /**
   * The prompt-cache keep-alive measurement (task r-20261203-62), from the `cache-keep-alive` rows the Anthropic
   * provider logs: how many keep-alives ran, how many of them moved a prefix to the 1-hour TTL, and the cache
   * tokens they read (refreshed at 0.1× input price) and wrote (5m 1.25×, 1h 2×). Measured, never estimated.
   *
   * @param since - Only rows logged at or after this time (ms since 1970); all when unset.
   * @returns The counts and token sums.
   */
  cacheKeepAlive(since = 0): { keepAlives: number; switches1h: number; readTokens: number; writeTokens: number } {
    const out = { keepAlives: 0, switches1h: 0, readTokens: 0, writeTokens: 0 };
    try {
      const found = this.db.prepare("SELECT usage FROM telemetry WHERE surface = 'cache-keep-alive' AND at >= ?").all(since) as Array<{ usage: string }>;
      for (const r of found) {
        const u = JSON.parse(r.usage) as Record<string, unknown>;
        out.keepAlives++;
        if (u.action === "switch-1h") out.switches1h++;
        if (typeof u.cache_read_input_tokens === "number") out.readTokens += u.cache_read_input_tokens;
        if (typeof u.cache_creation_input_tokens === "number") out.writeTokens += u.cache_creation_input_tokens;
      }
    } catch {
      // Best effort: a broken row or file reads as no measurement.
    }
    return out;
  }

  /**
   * The prompt-cache read measurement of the real answers (task r-20261203-41): of all prompt tokens the model
   * calls carried (`input_tokens` is the whole prompt), how many were read from the cache and how many written,
   * the hit ratio, and the controlled model switches (a quota ended and another model answered) with the prefix
   * tokens they had to write again. Keep-alive and preflight rows are not counted here (see {@link cacheKeepAlive}).
   * Measured, never estimated.
   *
   * @param since - Only rows logged at or after this time (ms since 1970); all when unset.
   * @returns The sums, `hitRatio` (0..1, 0 when no prompt was seen), and the switch counts.
   */
  cacheRead(since = 0): { calls: number; promptTokens: number; readTokens: number; writeTokens: number; hitRatio: number; modelSwitches: number; switchRewriteTokens: number } {
    const out = { calls: 0, promptTokens: 0, readTokens: 0, writeTokens: 0, hitRatio: 0, modelSwitches: 0, switchRewriteTokens: 0 };
    try {
      const found = this.db.prepare("SELECT surface, usage FROM telemetry WHERE surface IN ('main','helper','other','model-switch') AND at >= ?").all(since) as Array<{ surface: string; usage: string }>;
      for (const r of found) {
        const u = JSON.parse(r.usage) as Record<string, unknown>;
        if (r.surface === "model-switch") {
          out.modelSwitches++;
          if (typeof u.cache_creation_estimate === "number") out.switchRewriteTokens += u.cache_creation_estimate;
          continue;
        }
        out.calls++;
        if (typeof u.input_tokens === "number") out.promptTokens += u.input_tokens;
        if (typeof u.cache_read_input_tokens === "number") out.readTokens += u.cache_read_input_tokens;
        if (typeof u.cache_creation_input_tokens === "number") out.writeTokens += u.cache_creation_input_tokens;
      }
      out.hitRatio = out.promptTokens > 0 ? Math.min(1, out.readTokens / out.promptTokens) : 0;
    } catch {
      // Best effort: a broken row or file reads as no measurement.
    }
    return out;
  }

  /**
   * Deletes rows older than a time, so the file stays small (best effort).
   *
   * @param before - Rows logged before this time (ms since 1970) are removed.
   */
  prune(before: number): void {
    try {
      this.db.prepare("DELETE FROM telemetry WHERE at < ?").run(before);
    } catch {
      // Best effort.
    }
  }

  /** Closes the database (tests and shutdown). */
  close(): void {
    this.db.close();
  }
}
