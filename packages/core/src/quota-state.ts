import { readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";
import { detectLimit, pruneLimits, type LimitMemory } from "@kesher/shared";

type Provider = keyof LimitMemory;
/** Only the cooldown, HTTP status and recognized provider codes may reach disk. */
export type QuotaState = NonNullable<LimitMemory[Provider]> & {
  status?: number;
  codes: (number | string)[];
};

function deadline(value: string, now: number, reset: boolean): number | undefined {
  const s = value.trim();
  let at = Date.parse(s);
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    at = reset && n >= 1e9 ? (n >= 1e12 ? n : n * 1000) : now + n * 1000;
  } else if (/^(?:\d+(?:\.\d+)?(?:ms|[smh]))+$/i.test(s)) {
    at = now;
    for (const [, n, unit] of s.toLowerCase().matchAll(/(\d+(?:\.\d+)?)(ms|[smh])/g)) {
      at += Number(n) * (unit === "h" ? 3600000 : unit === "m" ? 60000 : unit === "s" ? 1000 : 1);
    }
  }
  return at > now && at <= now + 7 * 86400000 ? Math.ceil(at) : undefined;
}

/**
 * Extract a safe cooldown from an HTTP failure, ACP error or CLI diagnostic.
 * @param raw - Original error including nested response data. Never serialized.
 * @param now - Observation time in milliseconds.
 */
export function parseQuota(raw: unknown, now: number): QuotaState | undefined {
  const seen = new Set<unknown>();
  const codes = new Set<string | number>();
  const messages: string[] = [];
  let status: number | undefined;
  let retry: number | undefined;
  let delay: number | undefined;
  let reset: number | undefined;
  let empty = false;

  function visit(value: unknown, name = "", depth = 0): void {
    if (value == null || depth > 12 || seen.size > 128) return;
    if (typeof value === "object") {
      if (seen.has(value)) return;
      seen.add(value);
      if (value instanceof Headers) {
        value.forEach((v, k) => visit(v, k, depth + 1));
        return;
      }
      if (value instanceof Error) {
        visit(value.message, "message", depth + 1);
        visit(value.cause, "cause", depth + 1);
        visit((value as Error & { body?: unknown }).body, "body", depth + 1);
      }
      for (const [k, v] of Object.entries(value)) {
        if (Array.isArray(value) || /^(item|result|error|errors|cause|response|data|details|body|message|stderr|headers|rateHeaders|status|statusCode|code|type|reason|retry[-_]?after|retryDelay|retryAfterMs|(?:x-)?ratelimit-.*)$/i.test(k)) visit(v, k.toLowerCase(), depth + 1);
      }
      return;
    }
    const s = String(value).trim();
    if (name === "retryafterms") {
      retry ??= deadline(String(Number(s) / 1000), now, false);
    } else if (name === "retrydelay") {
      delay ??= deadline(s, now, false);
    } else if (/^retry[-_]?after$/i.test(name)) {
      retry ??= deadline(s, now, false);
    } else if (/^(x-)?ratelimit-remaining/.test(name)) {
      if (s === "0") empty = true;
    } else if (/^(x-)?ratelimit-reset/.test(name)) {
      reset = Math.max(reset ?? 0, deadline(s, now, true) ?? 0) || undefined;
    } else if (/^(status|statuscode|code|type|reason)$/.test(name)) {
      if (/^[1-5]\d\d$/.test(s) && (s === "429" || !status)) status = Number(s);
      if (name === "code" && /^-?\d{1,9}$/.test(s)) codes.add(Number(s));
      if (/^(RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|rate_limit_error|insufficient_quota|quota_exceeded|too_many_requests)$/i.test(s)) codes.add(s);
    } else if (typeof value === "string") {
      if (s.startsWith("{") || s.startsWith("[")) {
        try {
          visit(JSON.parse(s), "", depth + 1);
          return;
        } catch { /* Mixed CLI output. */ }
      }
      messages.push(s);
      if (/\bRESOURCE_EXHAUSTED\b/i.test(s)) codes.add("RESOURCE_EXHAUSTED");
      if (/\b429\b/.test(s)) status = 429;
      for (const line of s.split(/\r?\n/)) {
        const header = /^\s*(retry-after|(?:x-)?ratelimit-[\w-]+):\s*(.+)$/i.exec(line);
        if (header) visit(header[2], header[1]!.toLowerCase(), depth + 1);
        else if (line.includes("{") && line.trimEnd().endsWith("}")) {
          try { visit(JSON.parse(line.slice(line.indexOf("{"))), "", depth + 1); } catch { /* Plain text. */ }
        }
      }
    }
  }
  visit(raw);
  const text = messages.join("\n");
  if (/concurren/i.test(text)) return undefined;
  const hit = detectLimit([text, ...codes].join(" "), now, status)
    ?? (empty || retry || delay || codes.has("insufficient_quota") ? detectLimit("rate limit", now) : undefined);
  if (!hit) return undefined;
  const until = retry ?? delay ?? reset;
  return { ...hit, ...(until ? { until, estimated: false } : {}), at: now, status, codes: [...codes] };
}

/** Short-lived connections keep the database unlocked between inbox runs. */
export class QuotaStore {
  /** @param path - Database path beside the inbox. @param jsonOnly - Simulate a runtime without SQLite. */
  constructor(private readonly path: string, private readonly jsonOnly = false) {}

  private open() {
    if (this.jsonOnly) return;
    try {
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
      const db = new DatabaseSync(this.path);
      db.exec("CREATE TABLE IF NOT EXISTS quota (provider TEXT PRIMARY KEY, state TEXT NOT NULL)");
      return db;
    } catch {
      return undefined;
    }
  }

  /** Read persisted provider cooldowns from the local database or desktop fallback. */
  read(): Partial<Record<Provider, QuotaState>> {
    const db = this.open();
    try {
      if (!db) return JSON.parse(readFileSync(this.path + ".json", "utf8"));
      return Object.fromEntries(db.prepare("SELECT provider, state FROM quota").all().map((row) => [row.provider, JSON.parse(String(row.state))]));
    } catch {
      return {};
    } finally {
      db?.close();
    }
  }

  /**
   * Restore only live, validated limits.
   * @param now - Current time in milliseconds.
   */
  active(now: number): LimitMemory {
    return pruneLimits(this.read(), now);
  }

  /**
   * Save normalized fields only. Storage failures must not interrupt failover.
   * @param provider - Inbox executor.
   * @param state - Parsed limit with no response or message.
   */
  put(provider: Provider, state: QuotaState): void {
    const { kind, until, estimated, at, status, codes } = state;
    const safe = { kind, until, estimated, at, status, codes };
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const db = this.open();
      if (!db) {
        const file = this.path + ".json";
        writeFileSync(file + ".tmp", JSON.stringify({ ...this.read(), [provider]: safe }));
        renameSync(file + ".tmp", file);
        return;
      }
      try {
        db.prepare("INSERT OR REPLACE INTO quota VALUES (?, ?)").run(provider, JSON.stringify(safe));
      } finally {
        db.close();
      }
    } catch { /* The inbox retains the in-memory cooldown. */ }
  }
}
