/**
 * Rate-limit and quota signal parsing (task r-20261202-59): one place that reads a provider's answer — an HTTP status,
 * the `retry-after` / `x-ratelimit-*` headers, a JSON or plain body, or the text a CLI / ACP wrapper printed — and
 * turns it into a {@link RateLimitSignal} the QuotaState store persists.
 *
 * The rule: nothing is thrown away. The raw text (or the raw body's start) is kept next to the parsed fields, so a
 * 429 that came as `{"error":{"status":"RESOURCE_EXHAUSTED"}}` still reads `RESOURCE_EXHAUSTED` after the ACP or CLI
 * wrapper has cut it to one line, and a header the app did not know is still in {@link RateLimitSignal.headers}.
 *
 * This module keeps no state and does no I/O; the SQLite store lives in the app (core).
 */

/** What the answer said about its limit. */
export type RateLimitKind = "rate-limit" | "quota-exhausted" | "concurrency" | "billing" | "unknown";

/** One parsed rate-limit / quota signal. */
export interface RateLimitSignal {
  /** The HTTP status when the answer was HTTP, else 0. */
  status: number;
  /** What the answer meant: 429 / `RESOURCE_EXHAUSTED` / a concurrency limit / billing. */
  kind: RateLimitKind;
  /** How long to wait before asking again (ms), when the answer said (or the code read one out of the text). */
  retryMs?: number;
  /** The model or resource the limit was about, when the answer named one. */
  resource?: string;
  /** The remaining quota, when the answer gave it: a share 0…1 or a count. */
  remaining?: number | string;
  /** The moment the quota comes back (ms since epoch), when the answer named a reset time. */
  resetAt?: number;
  /** `retry-after` and every `x-ratelimit-*` / `ratelimit-*` header of the answer, lower-cased, verbatim. */
  headers: Record<string, string>;
  /** The provider's own status word, when the body held one (`RESOURCE_EXHAUSTED`, `rate_limit_exceeded`…). */
  code?: string;
  /** The raw text the signal was read from, kept as it came (cut to {@link RATE_LIMIT_PARSE.maxRawChars}). */
  raw: string;
}

/** Caps of the parse (kept small: a signal is stored per event). */
export const RATE_LIMIT_PARSE = {
  /** Longest raw text kept per signal. */
  maxRawChars: 600,
  /** Longest single header value kept. */
  maxHeaderChars: 80,
  /** Longest body read out of the raw text before its fields are looked at. */
  maxBodyChars: 4000,
  /** Longest wait a `Retry-After` may ask for (24 h). */
  maxRetryMs: 86_400_000,
} as const;

/** How much the QuotaState store keeps of the raw text. */
const RAW = RATE_LIMIT_PARSE.maxRawChars;
const HDR = RATE_LIMIT_PARSE.maxHeaderChars;

/** A duration string: `1m30s`, `90s`, `2h`, `1d`, a bare number of seconds. */
const DUR_RE = /^(\d+(?:\.\d+)?)\s*(ms|s(?:ec(?:onds?)?)?|m(?:in(?:utes?)?)?|h(?:ours?)?|d(?:ays?)?)$/i;

/**
 * Parses a duration string into milliseconds.
 *
 * @param s - `1m30s`, `90s`, `2h`, `1d`, or a number of seconds.
 * @returns The wait in ms, or `undefined` when it is not a duration.
 */
export function parseDurationMs(s: string): number | undefined {
  const t = s.trim();
  if (!t) return undefined;
  const bare = Number(t);
  if (Number.isFinite(bare)) return Math.min(RATE_LIMIT_PARSE.maxRetryMs, Math.max(0, Math.round(bare * 1000)));
  const m = DUR_RE.exec(t.replace(/\s+/g, ""));
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = (m[2] ?? "s").toLowerCase();
  const mult = unit.startsWith("ms") ? 1 : unit.startsWith("h") ? 3_600_000 : unit.startsWith("d") ? 86_400_000 : unit.startsWith("m") ? 60_000 : 1000;
  return Math.min(RATE_LIMIT_PARSE.maxRetryMs, Math.max(0, Math.round(n * mult)));
}

/**
 * Reads `Retry-After`: seconds, a duration like `1m30s`, or an HTTP date.
 *
 * @param value - The header's value.
 * @param now - The clock, for an HTTP date.
 * @returns The wait in ms, or `undefined`.
 */
export function parseRetryAfter(value: string | undefined, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const direct = parseDurationMs(value);
  if (direct !== undefined) return direct;
  const at = Date.parse(value.trim());
  if (!Number.isFinite(at)) return undefined;
  return Math.min(RATE_LIMIT_PARSE.maxRetryMs, Math.max(0, at - now));
}

/** Header names that say how long to wait or how much is left. */
export const RATE_LIMIT_HEADERS = ["retry-after", "x-ratelimit-limit-requests", "x-ratelimit-remaining-requests", "x-ratelimit-reset-requests"] as const;

/**
 * Picks the rate-limit headers out of any header map: `retry-after`, `x-ratelimit-*` and `ratelimit-*`, lower-cased
 * and verbatim. Works on a `Headers`, a plain object, or a `Map`.
 *
 * @param headers - The answer's headers.
 * @returns Those headers, lower-cased; empty when there are none.
 */
export function pickRateLimitHeaders(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const each = (fn: (k: string, v: string) => void): void => {
    if (!headers) return;
    if (typeof (headers as { forEach?: unknown }).forEach === "function") {
      (headers as Headers).forEach((v, k) => fn(String(k), String(v)));
      return;
    }
    if (headers instanceof Map) {
      for (const [k, v] of headers as Map<string, string>) fn(String(k), String(v));
      return;
    }
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) fn(String(k), v === undefined || v === null ? "" : String(v));
  };
  each((k, v) => {
    const key = k.toLowerCase();
    if (key === "retry-after" || key.startsWith("x-ratelimit-") || key.startsWith("ratelimit-")) out[key] = v.slice(0, HDR);
  });
  return out;
}

/** The codes that mean "wait", in the order they are tested. */
const CODES: ReadonlyArray<[RateLimitKind, RegExp]> = [
  ["quota-exhausted", /resource[_\-\s]?exhausted|quota[_\s]?(exceeded|reached|limit)|usage[_\s]?limit|limit[_\s]?(reached|exceeded)|ai[_\s]?credits?/i],
  ["concurrency", /concurrent|concurrency|too many (parallel|at once)/i],
  ["billing", /billing|insufficient[_\s]?quota|payment required|credit balance/i],
  ["rate-limit", /rate[\s_\-\u2010]?limit|too many requests|\b429\b|requests? per (minute|second|hour)|try again (later|in)/i],
];

/** Which kind a text is. */
export function rateLimitKindOf(text: string, status?: number): RateLimitKind {
  if (status === 429) {
    // A 429 with a quota word is the quota; with a concurrency word it is "too many at once".
    for (const [kind, re] of CODES) if (re.test(text) && kind !== "rate-limit") return kind;
    return "rate-limit";
  }
  for (const [kind, re] of CODES) if (re.test(text)) return kind;
  return "unknown";
}

/**
 * Finds a wait the text asks for: `retry in 1h35m`, `Retry-After: 30`, `resets in 90 seconds`, `try again in 2m`.
 *
 * @param text - The raw text.
 * @returns The wait in ms, or `undefined`.
 */
export function findRetryInText(text: string): number | undefined {
  const m = /(?:retry|try again|reset|wait|available again)[^\d\n]{0,40}(\d+(?:\.\d+)?\s*(?:ms|s(?:ec(?:onds?)?)?|m(?:in(?:utes?)?)?|h(?:ours?)?|d(?:ays?)?))/i.exec(text);
  if (m) {
    const ms = parseDurationMs(m[1] ?? "");
    if (ms !== undefined) return ms;
  }
  const ra = /retry-after["':\s=]+(\d+|\d+(?:\.\d+)?\s*[smhd](?:\s*\d+\s*s)?)/i.exec(text);
  return ra ? parseDurationMs(ra[1] ?? "") : undefined;
}

/** A remaining-quota number out of text: `23 left`, `remaining: 1200`, `x-ratelimit-remaining: 5`. */
export function findRemainingInText(text: string): number | undefined {
  const m = /(?:remaining|left|available)[^\d\n]{0,20}(\d[\d,_]*)/i.exec(text);
  if (!m) return undefined;
  const n = Number((m[1] ?? "").replace(/[, _]/g, ""));
  return Number.isFinite(n) ? n : undefined;
}

/** A provider's own status word: `RESOURCE_EXHAUSTED`, `rate_limit_exceeded`, `insufficient_quota`. */
export function findStatusCode(text: string): string | undefined {
  const m = /"(?:status|code|type)"\s*:\s*"([A-Za-z][A-Za-z0-9_.\-]{2,60})"/.exec(text);
  if (m && /[A-Z_]{4,}|_/.test(m[1] ?? "")) return m[1];
  const bare = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,4})\b/.exec(text);
  return bare ? bare[1] : undefined;
}

/** A reset moment out of text: `resets at 2026-12-05T14:00:00Z`, `quota resets 5 Dec 14:00 UTC`. */
export function findResetAt(text: string, now: number = Date.now()): number | undefined {
  const m = /(reset|resets|available again|refreshes?)[^\n]{0,30}(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/i.exec(text);
  if (!m) return undefined;
  const at = Date.parse((m[2] ?? "").replace(" ", "T"));
  return Number.isFinite(at) && at > now ? at : undefined;
}

/** What a raw text looked at as a body: the fields inside it, if it is JSON. */
function fromJson(text: string, now: number): Partial<RateLimitSignal> | undefined {
  const start = text.search(/[[{]/);
  if (start < 0) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text.slice(start, start + RATE_LIMIT_PARSE.maxBodyChars));
  } catch {
    return undefined;
  }
  const seen: string[] = [];
  const walk = (x: unknown, depth: number): string[] => {
    if (depth > 6 || x === undefined) return [];
    if (typeof x === "string") {
      if (/resource[_\-\s]?exhausted|rate[\s_\-\u2010]?limit|quota|too many requests/i.test(x)) seen.push(x);
      return [];
    }
    if (typeof x === "number" || typeof x === "boolean") return [];
    if (Array.isArray(x)) return x.flatMap((v) => walk(v, depth + 1));
    if (typeof x !== "object") return [];
    const o = x as Record<string, unknown>;
    const status = typeof o.status === "string" ? o.status : undefined;
    const code = typeof o.code === "string" ? o.code : status;
    if (status || code) seen.push(`${code ?? ""} ${status ?? ""}`.trim());
    if (typeof o.remaining === "number") seen.push(`remaining ${o.remaining}`);
    for (const v of Object.values(o)) seen.push(...walk(v, depth + 1));
    return seen;
  };
  const found = walk(body, 0).filter(Boolean);
  if (!found.length) return undefined;
  const all = found.join(" | ");
  return {
    kind: rateLimitKindOf(all, 429),
    code: findStatusCode(all) ?? findStatusCode(text) ?? undefined,
    retryMs: findRetryInText(text) ?? findRetryInText(all),
    remaining: findRemainingInText(all),
    resetAt: findResetAt(text, now) ?? findResetAt(all, now),
    resource: resourceOf(text) ?? resourceOf(all),
  };
}

/** A model or resource name the text mentions: `model gemini-2.5-pro`, `model: "claude-sonnet-4"`. */
export function resourceOf(text: string): string | undefined {
  const m = /(?:model|resource|provider)["'\s:=]+([A-Za-z0-9][A-Za-z0-9._\-/:]{1,60})/i.exec(text);
  return m && !/^(the|is|not|unknown|used)$/i.test(m[1] ?? "") ? m[1] : undefined;
}

/** What to parse: the text, and (when there was an HTTP answer) its status and headers. */
export interface RateLimitInput {
  /** What the answer or the wrapper printed: an error message, a body, a CLI's lines. */
  text: string;
  /** The HTTP status, when the answer was HTTP. */
  status?: number;
  /** The answer's headers (any header map). */
  headers?: unknown;
  /** The clock, for a reset time. */
  now?: number;
}

/**
 * Reads every rate-limit / quota signal out of one answer: the HTTP status, the headers, and whatever the body or the
 * CLI / ACP wrapper's text says. The raw text is kept as it came (cut to {@link RATE_LIMIT_PARSE.maxRawChars}) so the
 * original error context is never lost when a wrapper cuts it down.
 *
 * @param input - The text, with the status and headers when there was an HTTP answer.
 * @returns The signal; `kind: "unknown"` and no `retryMs` when nothing in it says "limit".
 */
export function parseRateLimitSignal(input: RateLimitInput): RateLimitSignal {
  const now = input.now ?? Date.now();
  const text = String(input.text ?? "");
  const headers = pickRateLimitHeaders(input.headers);
  const status = Number.isFinite(input.status) ? Math.trunc(Number(input.status)) : 0;
  const kindOfText = rateLimitKindOf(text, status || undefined);
  const retryFromHeaders = parseRetryAfter(headers["retry-after"], now);
  const resetHeaders = headers["x-ratelimit-reset"] ?? headers["ratelimit-reset"] ?? headers["x-ratelimit-reset-requests"];
  const resetHeaderMs = resetHeaders ? parseDurationMs(resetHeaders) : undefined;
  const resetEpoch = resetHeaders && Number.isFinite(Number(resetHeaders)) ? Number(resetHeaders) * (Number(resetHeaders) > 1e12 ? 1 : 1000) : undefined;
  const fromBody = fromJson(text, now);
  const raw = text.length > RAW ? text.slice(0, RAW) : text;
  const kind: RateLimitKind = kindOfText === "unknown" ? (fromBody?.kind ?? "unknown") : kindOfText;
  const code = findStatusCode(text) ?? fromBody?.code;
  const remaining = firstNumber(headers["x-ratelimit-remaining-requests"] ?? headers["x-ratelimit-remaining"]) ?? (Number.isFinite(Number(fromBody?.remaining)) ? Number(fromBody?.remaining) : undefined);
  const retryFromResetEpoch = resetEpoch !== undefined ? Math.max(0, resetEpoch - now) : undefined;
  const retry = retryFromHeaders ?? resetHeaderMs ?? retryFromResetEpoch ?? findRetryInText(text) ?? fromBody?.retryMs;
  const resetAt = findResetAt(text, now) ?? fromBody?.resetAt ?? resetEpoch;
  return {
    status,
    kind,
    ...(retry !== undefined ? { retryMs: retry } : {}),
    ...(resourceOf(text) ?? fromBody?.resource ? { resource: resourceOf(text) ?? fromBody?.resource } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(resetAt !== undefined ? { resetAt } : {}),
    headers,
    ...(code !== undefined ? { code } : {}),
    raw,
  };
}

function firstNumber(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Whether a text carries a rate-limit or quota signal at all (the QuotaState store logs only these).
 *
 * @param text - An error message or the wrapper's output.
 * @param status - The HTTP status, when there was one.
 * @returns True when something in it says "limit".
 */
export function hasRateLimitSignal(text: string, status?: number): boolean {
  return rateLimitKindOf(text, status) !== "unknown";
}