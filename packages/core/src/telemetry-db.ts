/**
 * The telemetry table (task r-20261203-35): one SQLite row per token-count call, holding the surface that asked,
 * the Anthropic usage fields as they came back, and the counted tokens. It backs "how many tokens did each surface
 * spend on counting/preflight" without a model run: `/v1/messages/count_tokens` is free, but its numbers show how
 * heavy a payload is before it is sent.
 *
 * Writes are best effort — telemetry never breaks a call. `node:sqlite` (built into Node 22.13+) needs no package.
 * The desktop app's Electron 33 runs Node 20, which has no `node:sqlite`; there {@link openTelemetry} falls back to
 * {@link TelemetryFile}, a JSON-lines file (`telemetry.jsonl`) with the same methods. No native module or wasm file is
 * added to the installer (better-sqlite3 needs an Electron rebuild, sql.js adds ~1 MB), so the install size is unchanged.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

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

/** The keep-alive sums over the `usage` objects of `cache-keep-alive` rows. */
function sumKeepAlive(usages: Array<Record<string, unknown>>): { keepAlives: number; switches1h: number; readTokens: number; writeTokens: number } {
  const out = { keepAlives: 0, switches1h: 0, readTokens: 0, writeTokens: 0 };
  for (const u of usages) {
    out.keepAlives++;
    if (u.action === "switch-1h") out.switches1h++;
    if (typeof u.cache_read_input_tokens === "number") out.readTokens += u.cache_read_input_tokens;
    if (typeof u.cache_creation_input_tokens === "number") out.writeTokens += u.cache_creation_input_tokens;
  }
  return out;
}

/** The prompt-cache read sums over answer rows (`main`/`helper`/`other`) and `model-switch` rows. */
function sumCacheRead(found: Array<{ surface: string; usage: Record<string, unknown> }>): { calls: number; promptTokens: number; readTokens: number; writeTokens: number; hitRatio: number; modelSwitches: number; switchRewriteTokens: number } {
  const out = { calls: 0, promptTokens: 0, readTokens: 0, writeTokens: 0, hitRatio: 0, modelSwitches: 0, switchRewriteTokens: 0 };
  for (const { surface, usage: u } of found) {
    if (surface === "model-switch") {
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
  return out;
}

/** The telemetry database: a small SQLite file with the {@link SCHEMA} table. */
export class TelemetryDb {
  private readonly db: DatabaseSyncType;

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
    // Loaded here, not at the top, so this module still loads on Node 20 (the constructor throws there).
    const mod = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => DatabaseSyncType };
    this.db = new mod.DatabaseSync(file);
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
    try {
      const found = this.db.prepare("SELECT usage FROM telemetry WHERE surface = 'cache-keep-alive' AND at >= ?").all(since) as Array<{ usage: string }>;
      return sumKeepAlive(found.map((r) => JSON.parse(r.usage) as Record<string, unknown>));
    } catch {
      return sumKeepAlive([]); // Best effort: a broken row or file reads as no measurement.
    }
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
    try {
      const found = this.db.prepare("SELECT surface, usage FROM telemetry WHERE surface IN ('main','helper','other','model-switch') AND at >= ?").all(since) as Array<{ surface: string; usage: string }>;
      return sumCacheRead(found.map((r) => ({ surface: r.surface, usage: JSON.parse(r.usage) as Record<string, unknown> })));
    } catch {
      return sumCacheRead([]); // Best effort: a broken row or file reads as no measurement.
    }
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

/**
 * The telemetry store for runtimes without `node:sqlite` (Electron 33 / Node 20): one JSON object per line in a file,
 * the rows also kept in memory. Same methods as {@link TelemetryDb}; every write is best effort.
 */
export class TelemetryFile {
  private all: TelemetryRow[] = [];
  private nextId = 1;

  /**
   * Opens (or creates) the file and reads the rows already in it; a broken line is skipped.
   *
   * @param file - The JSON-lines file's path.
   * @param now - The clock; injectable for tests.
   */
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    if (!existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      try {
        const r = JSON.parse(line) as TelemetryRow;
        if (typeof r.at === "number" && typeof r.surface === "string" && r.usage && typeof r.tokens === "number") {
          this.all.push({ ...r, id: this.nextId++ });
        }
      } catch {
        // Skip a broken line.
      }
    }
  }

  /** Logs one usage reading (see {@link TelemetryDb.log}). */
  log(surface: string, usage: Record<string, unknown>, tokens?: number): void {
    const row: TelemetryRow = { id: this.nextId++, at: this.now(), surface, usage, tokens: tokens ?? countTokensOf(usage) };
    this.all.push(row);
    try {
      appendFileSync(this.file, JSON.stringify({ at: row.at, surface, usage, tokens: row.tokens }) + "\n");
    } catch {
      // Best effort.
    }
  }

  /** Logs one count_tokens result (see {@link TelemetryDb.logCountTokens}). */
  logCountTokens(surface: string, usage: Record<string, unknown>): void {
    this.log(surface, usage);
  }

  /** The logged rows, newest first, optionally of one surface. */
  rows(surface?: string): TelemetryRow[] {
    return this.all.filter((r) => !surface || r.surface === surface).reverse();
  }

  /** The keep-alive measurement (see {@link TelemetryDb.cacheKeepAlive}). */
  cacheKeepAlive(since = 0): { keepAlives: number; switches1h: number; readTokens: number; writeTokens: number } {
    return sumKeepAlive(this.all.filter((r) => r.surface === "cache-keep-alive" && r.at >= since).map((r) => r.usage));
  }

  /** The prompt-cache read measurement (see {@link TelemetryDb.cacheRead}). */
  cacheRead(since = 0): { calls: number; promptTokens: number; readTokens: number; writeTokens: number; hitRatio: number; modelSwitches: number; switchRewriteTokens: number } {
    return sumCacheRead(this.all.filter((r) => ["main", "helper", "other", "model-switch"].includes(r.surface) && r.at >= since));
  }

  /** Deletes rows older than a time and rewrites the file (best effort). */
  prune(before: number): void {
    this.all = this.all.filter((r) => r.at >= before);
    try {
      writeFileSync(this.file, this.all.map((r) => JSON.stringify({ at: r.at, surface: r.surface, usage: r.usage, tokens: r.tokens }) + "\n").join(""));
    } catch {
      // Best effort.
    }
  }

  /** Nothing is held open. */
  close(): void {
    // Nothing to close.
  }
}

/**
 * Opens the telemetry store: `telemetry.db` with `node:sqlite` when the runtime has it, else `telemetry.jsonl`.
 *
 * @param root - KesherAI's data folder.
 * @param useSqlite - Opens the SQLite store (injectable, so tests can take the file fallback).
 * @returns A store; a missing `node:sqlite` never throws.
 */
export function openTelemetry(root: string, useSqlite: (file: string) => TelemetryDb = (f) => new TelemetryDb(f)): TelemetryDb | TelemetryFile {
  try {
    return useSqlite(join(root, "telemetry.db"));
  } catch {
    return new TelemetryFile(join(root, "telemetry.jsonl"));
  }
}
