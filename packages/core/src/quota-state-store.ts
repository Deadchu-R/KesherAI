/**
 * The QuotaState store (task r-20261202-59): what a provider's quota looks like right now, remembered in SQLite,
 * read from the answers themselves — the HTTP status and the `retry-after` / `x-ratelimit-*` headers, a
 * `RESOURCE_EXHAUSTED` in the body, and whatever a CLI or ACP wrapper printed.
 *
 * Two tables:
 * - `quota_state` — one row per provider (`providerId`), the last signal it gave, the raw error text of that signal,
 *   and when it is next allowed (`until`). This is what a caller asks before sending work.
 * - `quota_events` — every signal, newest first, with the raw text kept as it came, so a 429 cut to one line by a
 *   wrapper can still be read back with its status, code and headers.
 *
 * Nothing here decides a failover (that is `quota-failover.ts`) and nothing reads a provider live
 * (`antigravity-quota.ts`); this store only remembers what the answers said. Writes are best effort — a full or
 * locked database never breaks the call that produced the signal. `node:sqlite` (Node 22.13+) needs no package.
 */

import { DatabaseSync } from "node:sqlite";
import { parseRateLimitSignal, pickRateLimitHeaders, rateLimitKindOf, type RateLimitKind, type RateLimitSignal } from "@kesherai/shared";

/** How the store sees one provider's quota. */
export interface QuotaState {
  /** The provider: `gemini`, `claude`, `opencode`, `free-<id>`, `acp-<agent>`, … (the id the Quotas page uses). */
  providerId: string;
  /** A group, so several agents of one family share a bar: `gemini`, `claude`, `opencode`, `free`. */
  group?: string;
  /** The model or resource the last signal was about, when the answer named one. */
  resource?: string;
  /** What the last signal meant. */
  kind: RateLimitKind;
  /** The HTTP status of the last signal (0 when it came from a CLI's text, not from HTTP). */
  status: number;
  /** The provider's own status word: `RESOURCE_EXHAUSTED`, `rate_limit_exceeded`. */
  code?: string;
  /** The remaining quota the last answer reported (`x-ratelimit-remaining-requests` or the body's number). */
  remaining?: number | string;
  /** The window's limit, when the answer reported one (`x-ratelimit-limit-requests`). */
  limit?: number;
  /** When the wait of the last signal ends (ms since epoch): `retry-after` from the moment it came. */
  until?: number;
  /** When the quota comes back, when the answer said so. */
  resetAt?: number;
  /** The `retry-after` and `x-ratelimit-*` headers of the last signal, verbatim. */
  headers: Record<string, string>;
  /** The raw text of the last signal, as it came (cut to 600 characters). */
  raw: string;
  /** When the last signal arrived (ms since epoch). */
  at: number;
  /** How many signals this provider gave since the row was made. */
  signals: number;
  /** True while `until` is in the future: the caller should not send work now. */
  out: boolean;
}

/** What {@link SQLiteQuotaStateStore.record} and {@link SQLiteQuotaStateStore.observe} take. */
export interface QuotaSignalInput {
  /** The provider the answer came from. */
  providerId: string;
  /** What came back: the error text, the body, the CLI's or the ACP wrapper's lines. */
  text?: string;
  /** The HTTP status, when the answer was HTTP. */
  status?: number;
  /** The answer's headers (any header map: `Headers`, a plain object or a `Map`). */
  headers?: unknown;
  /** The model or resource the limit was about, when the caller knows it. */
  resource?: string;
  /** A group for the row, when the caller knows it. */
  group?: string;
  /** The clock (ms); tests pass their own. */
  now?: number;
}

/** One event row as {@link SQLiteQuotaStateStore.events} returns it. */
export interface QuotaEventRow {
  /** The row's id. */
  id: number;
  /** The provider. */
  providerId: string;
  /** When it arrived (ms). */
  at: number;
  /** The signal, as parsed. */
  signal: RateLimitSignal;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS quota_state (
  provider_id TEXT PRIMARY KEY,
  grp TEXT,
  resource TEXT,
  kind TEXT NOT NULL,
  status INTEGER NOT NULL DEFAULT 0,
  code TEXT,
  remaining TEXT,
  limit INTEGER,
  until INTEGER,
  reset_at INTEGER,
  headers TEXT NOT NULL DEFAULT '{}',
  raw TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL DEFAULT 0,
  signals INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS quota_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  status INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL,
  code TEXT,
  retry_ms INTEGER,
  reset_at INTEGER,
  headers TEXT NOT NULL DEFAULT '{}',
  raw TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS quota_events_provider ON quota_events (provider_id, at DESC);`;

/** How many event rows are kept per provider. */
const KEEP_PER_PROVIDER = 40;
/** How many events {@link SQLiteQuotaStateStore.events} gives back at most. */
const EVENTS_LIMIT = 200;

/**
 * The SQLite QuotaState store: parses what a provider answered (HTTP status, headers, `RESOURCE_EXHAUSTED`,
 * `Retry-After`, `x-ratelimit-*`, or the raw text of a CLI / ACP wrapper) and persists it, keeping the raw error
 * context next to the parsed fields.
 *
 * Writes are best effort: when the database cannot be opened or written, the methods return `undefined` (or the
 * signal it did parse) and never throw, so a rate-limit answer never breaks the call that produced it.
 *
 * @example
 * ```ts
 * const store = new SQLiteQuotaStateStore(join(paths.root, "quota-state.db"));
 * const s = store.observe({ providerId: "gemini", status: 429, headers: res.headers, text: await res.text() });
 * if (s?.out) await sleep(s.until! - Date.now()); // the provider said: not now
 * ```
 */
export class SQLiteQuotaStateStore {
  /** The database file; `:memory:` in tests. */
  readonly kind: "sqlite" | "none";
  private readonly db?: DatabaseSync;
  private readonly now: () => number;
  private readonly keep: number;

  /**
   * @param file - The SQLite file's path (`:memory:` for tests).
   * @param now - The clock (ms); defaults to `Date.now`.
   */
  constructor(file: string, now: () => number = Date.now, keep: number = KEEP_PER_PROVIDER) {
    this.now = now;
    this.keep = Math.max(1, keep);
    try {
      this.db = new DatabaseSync(file);
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec(SCHEMA);
      this.kind = "sqlite";
    } catch {
      // Best effort: no database means the store forgets, the app still runs.
      this.db = undefined;
      this.kind = "none";
    }
  }

  /**
   * Parses one answer and writes it down: the state row (overwritten) and an event row (kept).
   *
   * @param input - The provider, the text, the status and the headers.
   * @returns The state it stored, or `undefined` when there is no database.
   */
  record(input: QuotaSignalInput): QuotaState | undefined {
    const at = input.now ?? this.now();
    const signal = parseRateLimitSignal({ text: input.text ?? "", ...(input.status ? { status: input.status } : {}), ...(input.headers ? { headers: input.headers } : {}), now: at });
    const resource = input.resource ?? signal.resource;
    const group = input.group;
    const remaining = signal.remaining;
    const limit = firstNumber(signal.headers["x-ratelimit-limit-requests"] ?? signal.headers["x-ratelimit-limit"]);
    const until = signal.retryMs !== undefined ? at + signal.retryMs : undefined;
    const state: QuotaState = {
      providerId: input.providerId,
      ...(group ? { group } : {}),
      ...(resource ? { resource } : {}),
      kind: signal.kind,
      status: signal.status,
      ...(signal.code ? { code: signal.code } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(until !== undefined ? { until } : {}),
      ...(signal.resetAt !== undefined ? { resetAt: signal.resetAt } : {}),
      headers: signal.headers,
      raw: signal.raw,
      at,
      signals: 1,
      out: until !== undefined && until > at,
    };
    if (!this.db) return state;
    try {
      this.db
        .prepare(
          `INSERT INTO quota_state (provider_id, grp, resource, kind, status, code, remaining, limit, until, reset_at, headers, raw, at, signals)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
           ON CONFLICT(provider_id) DO UPDATE SET
             grp = COALESCE(excluded.grp, quota_state.grp),
             resource = COALESCE(excluded.resource, quota_state.resource),
             kind = excluded.kind, status = excluded.status, code = excluded.code,
             remaining = excluded.remaining, limit = excluded.limit, until = excluded.until,
             reset_at = excluded.reset_at, headers = excluded.headers, raw = excluded.raw,
             at = excluded.at, signals = quota_state.signals + 1`,
        )
        .run(
          state.providerId,
          state.group ?? null,
          state.resource ?? null,
          state.kind,
          state.status,
          state.code ?? null,
          remaining === undefined ? null : String(remaining),
          limit ?? null,
          state.until ?? null,
          state.resetAt ?? null,
          JSON.stringify(state.headers),
          state.raw,
          at,
        );
      this.db
        .prepare("INSERT INTO quota_events (provider_id, at, status, kind, code, retry_ms, reset_at, headers, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(state.providerId, at, state.status, state.kind, state.code ?? null, signal.retryMs ?? null, signal.resetAt ?? null, JSON.stringify(signal.headers), signal.raw);
      this.db.prepare("DELETE FROM quota_events WHERE provider_id = ? AND id NOT IN (SELECT id FROM quota_events WHERE provider_id = ? ORDER BY at DESC, id DESC LIMIT ?)").run(state.providerId, state.providerId, this.keep);
      state.signals = this.countSignals(state.providerId);
    } catch {
      // Best effort.
    }
    return state;
  }

  /**
   * Records only what says "limit" (a 429, a `RESOURCE_EXHAUSTED`, a `Retry-After`, an `x-ratelimit-*` header): the
   * quiet answers a caller sees all the time are not stored.
   *
   * @param input - The provider, the text, the status and the headers.
   * @returns The state it stored, or `undefined` when there is no signal, no database, or nothing to store.
   */
  observe(input: QuotaSignalInput): QuotaState | undefined {
    const text = input.text ?? "";
    const headers = input.headers;
    const hasHeader = Object.keys(pickRateLimitHeaders(input.headers)).length > 0;
    if (input.status !== 429 && !hasRateLimitWord(text, input.status) && !hasHeader) return undefined;
    return this.record(input);
  }

  /**
   * The provider's last state, or `undefined` when it was never recorded (or the store has no database).
   *
   * @param providerId - The provider.
   * @returns The stored state.
   */
  get(providerId: string): QuotaState | undefined {
    if (!this.db) return undefined;
    try {
      const row = this.db.prepare("SELECT * FROM quota_state WHERE provider_id = ?").get(providerId) as Row | undefined;
      return row ? fromRow(row) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Every provider's state, the ones still blocked first and then the newest.
   *
   * @param now - The clock (ms); a row is `out` while its `until` is after it.
   * @returns The stored states.
   */
  all(now: number = this.now()): QuotaState[] {
    if (!this.db) return [];
    try {
      const rows = this.db.prepare("SELECT * FROM quota_state ORDER BY (until IS NOT NULL AND until > ?) DESC, at DESC").all(now) as Row[];
      return rows.map(fromRow);
    } catch {
      return [];
    }
  }

  /**
   * The providers whose wait has not ended yet: the ones not to send work to now.
   *
   * @param now - The clock (ms).
   * @returns The blocked states, longest wait first.
   */
  blocked(now: number = this.now()): QuotaState[] {
    return this.all(now)
      .filter((s) => s.out && s.until !== undefined && s.until > now)
      .sort((a, b) => (b.until ?? 0) - (a.until ?? 0));
  }

  /**
   * Clears a provider's state (a key was added, the quota came back, the user asked again): the next answer starts
   * fresh. The event rows stay, so the history of what it said is not lost.
   *
   * @param providerId - The provider.
   * @returns True when a row was cleared.
   */
  clear(providerId: string): boolean {
    if (!this.db) return false;
    try {
      return (this.db.prepare("DELETE FROM quota_state WHERE provider_id = ?").run(providerId).changes ?? 0) > 0;
    } catch {
      return false;
    }
  }

  /**
   * The last signals of one provider, newest first, with the raw text of each.
   *
   * @param providerId - The provider.
   * @param limit - At most this many (default 20).
   * @returns The events.
   */
  events(providerId: string, limit: number = 20): QuotaEventRow[] {
    if (!this.db) return [];
    try {
      const rows = this.db
        .prepare("SELECT * FROM quota_events WHERE provider_id = ? ORDER BY at DESC, id DESC LIMIT ?")
        .all(providerId, Math.min(EVENTS_LIMIT, Math.max(1, limit))) as EventRow[];
      return rows.map((r) => ({
        id: Number(r.id),
        providerId: String(r.provider_id),
        at: Number(r.at),
        signal: {
          status: Number(r.status),
          kind: String(r.kind) as RateLimitKind,
          ...(r.retry_ms !== null ? { retryMs: Number(r.retry_ms) } : {}),
          ...(r.reset_at !== null ? { resetAt: Number(r.reset_at) } : {}),
          headers: parseJsonHeaders(r.headers),
          raw: String(r.raw ?? ""),
          ...(r.code !== null ? { code: String(r.code) } : {}),
        },
      }));
    } catch {
      return [];
    }
  }

  /** How many signals this provider gave since its row was made. */
  private countSignals(providerId: string): number {
    try {
      const row = this.db!.prepare("SELECT signals FROM quota_state WHERE provider_id = ?").get(providerId) as { signals?: unknown } | undefined;
      return Number(row?.signals ?? 1) || 1;
    } catch {
      return 1;
    }
  }

  /** Closes the database (the app does it when it stops). */
  close(): void {
    try {
      this.db?.close();
    } catch {
      // Nothing to do.
    }
  }
}

type Row = Record<string, unknown>;

/** One `quota_events` row. */
type EventRow = Row & { id: unknown; provider_id: unknown; at: unknown; status: unknown; kind: unknown; code: unknown; retry_ms: unknown; reset_at: unknown; headers: unknown; raw: unknown };

function fromRow(row: Row): QuotaState {
  const until = row.until === null || row.until === undefined ? undefined : Number(row.until);
  const remaining = row.remaining === null || row.remaining === undefined ? undefined : row.remaining;
  const at = Number(row.at ?? 0);
  return {
    providerId: String(row.provider_id),
    ...(row.grp ? { group: String(row.grp) } : {}),
    ...(row.resource ? { resource: String(row.resource) } : {}),
    kind: String(row.kind) as RateLimitKind,
    status: Number(row.status ?? 0),
    ...(row.code ? { code: String(row.code) } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(row.limit !== null && row.limit !== undefined ? { limit: Number(row.limit) } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(row.reset_at !== null && row.reset_at !== undefined ? { resetAt: Number(row.reset_at) } : {}),
    headers: parseJsonHeaders(row.headers),
    raw: String(row.raw ?? ""),
    at,
    signals: Number(row.signals ?? 1) || 1,
    out: until !== undefined && until > at,
  };
}

function parseJsonHeaders(v: unknown): Record<string, string> {
  try {
    const o = JSON.parse(String(v ?? "{}")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(o).map(([k, val]) => [k, String(val)]));
  } catch {
    return {};
  }
}

function firstNumber(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : undefined;
}

/** Whether a text says "limit" without parsing all of it (the cheap check before a write). */
function hasRateLimitWord(text: string, status?: number): boolean {
  if (status === 429) return true;
  return rateLimitKindOf(text) !== "unknown";
}