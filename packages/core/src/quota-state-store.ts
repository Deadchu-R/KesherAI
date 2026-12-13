/**
 * SQLite-backed QuotaState store and HTTP/error signal parser (task r-20261202-59).
 *
 * Why this exists: CLI and ACP wrappers sometimes re-throw provider errors as plain `Error` strings, dropping the
 * original HTTP status, `Retry-After` and `x-ratelimit-*` headers, and the response body that names
 * `RESOURCE_EXHAUSTED`. The hub page and the failover logic then guess at the limit and lose the reset time.
 *
 * This module gives every caller one place to:
 * - {@link parseQuotaSignal}: pull a structured signal out of anything it can see (status, headers map, body/text),
 *   keeping the raw pieces verbatim so nothing is lost in translation;
 * - {@link SqliteQuotaStateStore}: persist the latest signal per provider in a small SQLite table, so the state
 *   survives restarts and multiple processes can read it without racing on a JSON file.
 *
 * Pure parser + thin SQLite wrapper; no network, no secrets, no provider-specific logic. Tests drive both halves.
 */

import type { DatabaseSync } from "node:sqlite";

/** What kind of limit the signal describes. Mirrors LimitKind but stands alone so shared/ stays free of core deps. */
export type QuotaSignalKind = "rate" | "quota" | "session" | "unknown";

/**
 * One parsed quota/rate-limit signal. Every field is optional except `kind` and `at` so callers can record whatever
 * they managed to extract; `raw` always holds the original inputs so nothing is lost when a wrapper flattens them.
 */
export interface QuotaSignal {
  /** Provider/executor id the signal belongs to. */
  provider: string;
  /** Best-effort classification. */
  kind: QuotaSignalKind;
  /** HTTP status, when there was one. */
  status?: number;
  /** When the provider may be retried (ms since epoch), when known. */
  retryAfterMs?: number;
  /** The reset time the server advertised (ms since epoch), when any x-ratelimit-reset* header was present. */
  resetAtMs?: number;
  /** Remaining requests/tokens the server reported, when any. */
  remaining?: number;
  /** The limit the server reported, when any. */
  limit?: number;
  /** True when the body or message named RESOURCE_EXHAUSTED explicitly. */
  resourceExhausted?: boolean;
  /** When this signal was recorded (ms since epoch). */
  at: number;
  /** Raw inputs preserved verbatim so callers can re-parse or show them later. */
  raw: {
    status?: number;
    headers?: Record<string, string>;
    body?: string;
    message?: string;
  };
}

/** Input the parser accepts: anything a CLI/ACP wrapper might hand over. */
export interface QuotaSignalInput {
  /** Provider/executor id. Required so the row has a key. */
  provider: string;
  /** HTTP status, when available. */
  status?: number;
  /** Response headers (any casing; the parser lower-cases what it needs). */
  headers?: Record<string, string> | Headers;
  /** Response body or error text. */
  body?: string;
  /** Error message (often a wrapper's rewording of the body). */
  message?: string;
  /** Clock override for tests. */
  now?: number;
}

const RESOURCE_EXHAUSTED_RE = /RESOURCE_EXHAUSTED/i;
const QUOTA_TEXT_RE = /quota|usage limit|limit reached|exceeded your|out of (credits|quota)|credits? (exhausted|ran out)/i;
const SESSION_TEXT_RE = /session limit|5[\s-]?hour limit|you.?ve (hit|reached) your (usage |session )?limit|usage limit reached|limit will reset/i;
const RATE_TEXT_RE = /\b429\b|rate.?limit|too many requests/i;

/**
 * Reads a numeric header value, ignoring non-finite and negative numbers.
 *
 * @param v - The header value.
 * @returns The number, or undefined when it is not usable.
 */
function numHeader(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * Parses a Retry-After header: seconds or an HTTP-date. Returns ms from `now`, clamped to a sane range.
 *
 * @param v - The header value.
 * @param now - The clock (ms).
 * @returns Wait in ms, or undefined when the value is unusable.
 */
function parseRetryAfter(v: string | undefined, now: number): number | undefined {
  if (v === undefined) return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec >= 0) return Math.min(Math.max(sec * 1000, 0), 7 * 86_400_000);
  const date = Date.parse(trimmed);
  if (!Number.isFinite(date)) return undefined;
  const diff = date - now;
  return diff >= 0 ? Math.min(diff, 7 * 86_400_000) : undefined;
}

/**
 * Normalises headers to a plain lower-cased map. Accepts fetch's `Headers` or a plain object.
 *
 * @param h - The headers.
 * @returns Lower-cased map, or undefined when none were given.
 */
function normHeaders(h: Record<string, string> | Headers | undefined): Record<string, string> | undefined {
  if (!h) return undefined;
  const out: Record<string, string> = {};
  if (h instanceof Headers) {
    h.forEach((v, k) => {
      out[k.toLowerCase()] = v.slice(0, 200);
    });
  } else {
    for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = String(v ?? "").slice(0, 200);
  }
  return out;
}

/**
 * Classifies the signal from the text/status. Concurrency errors are not limits unless accompanied by 429.
 *
 * @param text - Combined body + message text.
 * @param status - HTTP status, when any.
 */
function classify(text: string, status: number | undefined): QuotaSignalKind {
  if (/concurren/i.test(text) && status !== 429) return "unknown";
  if (SESSION_TEXT_RE.test(text)) return "session";
  if (QUOTA_TEXT_RE.test(text) || RESOURCE_EXHAUSTED_RE.test(text)) return "quota";
  if (status === 429 || RATE_TEXT_RE.test(text)) return "rate";
  return "unknown";
}

/**
 * Pulls a structured quota/rate-limit signal out of whatever pieces the caller has. Never throws; missing pieces
 * become undefined fields. The raw inputs are kept verbatim so nothing is lost when a wrapper flattens them.
 *
 * @param input - Status, headers, body/message and provider id.
 * @returns The parsed signal.
 */
export function parseQuotaSignal(input: QuotaSignalInput): QuotaSignal {
  const now = input.now ?? Date.now();
  const headers = normHeaders(input.headers);
  const body = input.body?.slice(0, 4000);
  const message = input.message?.slice(0, 4000);
  const text = `${message ?? ""} ${body ?? ""}`;
  const kind = classify(text, input.status);
  const retryHeader = headers?.["retry-after"];
  const retryAfterMs = parseRetryAfter(retryHeader, now);
  const resetHeader =
    headers?.["x-ratelimit-reset"] ??
    headers?.["ratelimit-reset"] ??
    headers?.["x-ratelimit-reset-requests"] ??
    headers?.["x-ratelimit-reset-tokens"];
  let resetAtMs: number | undefined;
  if (resetHeader !== undefined) {
    const n = Number(resetHeader);
    if (Number.isFinite(n)) {
      // Servers send either epoch seconds, epoch ms, or seconds-until-reset. Treat > 1e12 as ms, > 1e9 as s, else delta.
      if (n > 1_000_000_000_000) resetAtMs = n;
      else if (n > 1_000_000_000) resetAtMs = n * 1000;
      else if (n >= 0) resetAtMs = now + n * 1000;
    }
  }
  const remaining =
    numHeader(headers?.["x-ratelimit-remaining"]) ??
    numHeader(headers?.["ratelimit-remaining"]);
  const limit =
    numHeader(headers?.["x-ratelimit-limit"]) ??
    numHeader(headers?.["ratelimit-limit"]);
  return {
    provider: input.provider.slice(0, 64),
    kind,
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(RESOURCE_EXHAUSTED_RE.test(text) ? { resourceExhausted: true } : {}),
    at: now,
    raw: {
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(headers ? { headers } : {}),
      ...(body ? { body } : {}),
      ...(message ? { message } : {}),
    },
  };
}

/** The store's contract, so tests can swap in a fake. */
export interface QuotaStateStore {
  /** Records a signal, replacing any earlier one for the same provider. */
  put(signal: QuotaSignal): void;
  /** The latest signal for a provider, or undefined when none was recorded. */
  get(provider: string): QuotaSignal | undefined;
  /** All recorded signals, newest first. */
  list(): QuotaSignal[];
  /** Drops everything (tests). */
  clear(): void;
  /** Closes the backing DB (no-op on fakes). */
  close(): void;
}

const CREATE_SQL = `
CREATE TABLE IF NOT EXISTS quota_state (
  provider TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status INTEGER,
  retry_after_ms INTEGER,
  reset_at_ms INTEGER,
  remaining INTEGER,
  limit_val INTEGER,
  resource_exhausted INTEGER,
  at INTEGER NOT NULL,
  raw_json TEXT NOT NULL
);
`;

/**
 * Deserialises a row back into a {@link QuotaSignal}. Assumes the row came from {@link SqliteQuotaStateStore.put}.
 *
 * @param row - The DB row.
 * @returns The signal.
 */
function rowToSignal(row: Record<string, unknown>): QuotaSignal {
  const raw = (() => {
    try {
      return JSON.parse(String(row.raw_json ?? "{}"));
    } catch {
      return {};
    }
  })();
  return {
    provider: String(row.provider ?? ""),
    kind: (row.kind as QuotaSignalKind) ?? "unknown",
    ...(row.status !== null && row.status !== undefined ? { status: Number(row.status) } : {}),
    ...(row.retry_after_ms !== null && row.retry_after_ms !== undefined ? { retryAfterMs: Number(row.retry_after_ms) } : {}),
    ...(row.reset_at_ms !== null && row.reset_at_ms !== undefined ? { resetAtMs: Number(row.reset_at_ms) } : {}),
    ...(row.remaining !== null && row.remaining !== undefined ? { remaining: Number(row.remaining) } : {}),
    ...(row.limit_val !== null && row.limit_val !== undefined ? { limit: Number(row.limit_val) } : {}),
    ...(row.resource_exhausted ? { resourceExhausted: true } : {}),
    at: Number(row.at ?? 0),
    raw,
  };
}

/**
 * SQLite-backed store. One row per provider; the latest write wins. The schema is created on first use, so callers
 * do not need a migration step.
 */
export class SqliteQuotaStateStore implements QuotaStateStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(CREATE_SQL);
  }

  put(signal: QuotaSignal): void {
    this.db.exec(
      `INSERT INTO quota_state (provider, kind, status, retry_after_ms, reset_at_ms, remaining, limit_val, resource_exhausted, at, raw_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         kind=excluded.kind,
         status=excluded.status,
         retry_after_ms=excluded.retry_after_ms,
         reset_at_ms=excluded.reset_at_ms,
         remaining=excluded.remaining,
         limit_val=excluded.limit_val,
         resource_exhausted=excluded.resource_exhausted,
         at=excluded.at,
         raw_json=excluded.raw_json`,
      [
        signal.provider,
        signal.kind,
        signal.status ?? null,
        signal.retryAfterMs ?? null,
        signal.resetAtMs ?? null,
        signal.remaining ?? null,
        signal.limit ?? null,
        signal.resourceExhausted ? 1 : 0,
        signal.at,
        JSON.stringify(signal.raw),
      ],
    );
  }

  get(provider: string): QuotaSignal | undefined {
    const row = this.db.prepare("SELECT * FROM quota_state WHERE provider = ?").get(provider) as Record<string, unknown> | undefined;
    return row ? rowToSignal(row) : undefined;
  }

  list(): QuotaSignal[] {
    const rows = this.db.prepare("SELECT * FROM quota_state ORDER BY at DESC").all() as Array<Record<string, unknown>>;
    return rows.map(rowToSignal);
  }

  clear(): void {
    this.db.exec("DELETE FROM quota_state");
  }

  close(): void {
    this.db.close();
  }
}