/**
 * Automatic fallback when a provider's usage limit is hit (Padius lesson, WORK_LIST 06).
 *
 * The task inbox already moves a waiting task to the next executor that has quota ({@link pickFailover}). This file adds
 * the three pieces that were missing for a limit hit in the middle of work:
 * - {@link detectLimit}: tells a limit (quota used up, HTTP 429, "session limit reached") from any other error, with the
 *   reset time when the text says it ("retry after 120", "try again in 1h35m", "resets at 5pm");
 * - {@link LimitMemory}: remembers each provider's reset time, so it is never tried again before then (also after a
 *   restart: the memory is saved with the queue);
 * - {@link pickLimitFallback}: the decision, which is {@link pickFailover} over rooms that include the memory, so the
 *   task's allowed set is kept (a security or private task never goes where it may not go; a provider that trains on
 *   data, a relay, a size cap and cost are all checked there).
 *
 * Terms of use (Roee's rule, the brief of 06): only the owner's own configured providers are ever candidates, each one
 * once. There is no second account of the same provider and no key rotation to get around a limit, so a provider that
 * hit its limit is simply skipped until its reset. Nothing here costs money.
 *
 * Pure (no I/O), so the PC, the page, the chat tool and the tests share it.
 */
import { FAILOVER_DEFAULTS, pickFailover, type ExecutorRoom, type FailoverDecision, type FailoverSettings, type FailoverTask } from "./quota-failover.js";
import type { InboxExecutor } from "./task-inbox.js";

/** What kind of limit it was. */
export type LimitKind = "rate" | "quota" | "session";

/** A limit found in an error text. */
export interface LimitHit {
  kind: LimitKind;
  /** When the provider is expected back (ms since epoch). */
  until: number;
  /** True when the text did not say and the time is a guess. */
  estimated: boolean;
}

/** One provider's remembered limit. */
export interface LimitEntry {
  kind: LimitKind;
  /** Not tried before this time (ms). */
  until: number;
  /** When the limit was seen (ms). */
  at: number;
  estimated: boolean;
}

/** The remembered limits, by provider (an executor id). */
export type LimitMemory = Partial<Record<Exclude<InboxExecutor, "auto">, LimitEntry>>;

/** The shortest and longest wait that is believed (a reset further than a week away is a parsing slip). */
const MIN_WAIT_MS = 30_000;
const MAX_WAIT_MS = 7 * 86_400_000;

/** Guessed waits when the text gives no time: a rate limit clears fast, a quota or session limit slowly. */
const GUESS_MS: Record<LimitKind, number> = { rate: 5 * 60_000, quota: 60 * 60_000, session: 60 * 60_000 };

const CONCURRENT_RE = /concurren/i;
const SESSION_RE = /session limit|5[\s-]?hour limit|you.?ve (hit|reached) your (usage |session )?limit|usage limit reached|limit will reset/i;
const QUOTA_RE = /quota|resource.?exhausted|usage limit|limit reached|exceeded your|daily limit|out of (credits|quota)|credits? (exhausted|ran out)/i;
const RATE_RE = /\b429\b|rate.?limit|too many requests/i;

/**
 * The seconds a text asks to wait: "retry-after: 120", "retry after 30s", "in 1h35m", "try again in 20 minutes".
 *
 * @param text - The error text.
 * @returns The wait in ms, or undefined when the text says none.
 */
function waitIn(text: string): number | undefined {
  const header = /retry[\s_-]?after"?\s*[:=]?\s*"?(\d{1,9})\s*(s|sec|seconds|m|min)?\b/i.exec(text);
  if (header) return Number(header[1]) * (/^m/i.test(header[2] ?? "") ? 60_000 : 1000);
  const after = /(?:retry|try again|resets?|available|wait)\s*(?:in|after)?([\s\S]{0,40})/i.exec(text)?.[1] ?? "";
  const h = Number(/(\d{1,2})\s*h/i.exec(after)?.[1] ?? 0);
  const m = Number(/(\d{1,3})\s*m/i.exec(after)?.[1] ?? 0);
  const s = Number(/(\d{1,4})\s*s\b/i.exec(after)?.[1] ?? 0);
  return h || m || s ? ((h * 60 + m) * 60 + s) * 1000 : undefined;
}

/**
 * The next time a clock reading ("resets at 5pm", "resets 17:30") comes round, as UTC. The text does not name a zone, so
 * the caller marks the time as a guess.
 *
 * @param text - The error text.
 * @param now - The time (ms).
 * @returns The time (ms), or undefined when the text has no clock reading after "reset".
 */
function clockIn(text: string, now: number): number | undefined {
  const c = /resets?\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (!c) return undefined;
  let hour = Number(c[1]);
  const min = Number(c[2] ?? 0);
  if (c[3]) hour = (hour % 12) + (c[3].toLowerCase() === "pm" ? 12 : 0);
  if (hour > 23 || min > 59) return undefined;
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, min);
  if (t <= now + MIN_WAIT_MS) t += 86_400_000;
  return t;
}

/**
 * Whether an error is a usage or rate limit, and when it ends. A "concurrent requests" answer is not a limit (the same
 * request goes again after a short wait elsewhere in the code). Paying more is never an answer.
 *
 * @param text - The error text, a status line or a message from a provider.
 * @param now - The time (ms).
 * @param http - The HTTP status, when there is one (429 counts as a rate limit).
 * @returns The limit, or undefined for any other error.
 */
export function detectLimit(text: string | undefined, now: number, http?: number): LimitHit | undefined {
  const t = text ?? "";
  if (CONCURRENT_RE.test(t) && http !== 429) return undefined;
  const kind: LimitKind | undefined = SESSION_RE.test(t) ? "session" : QUOTA_RE.test(t) ? "quota" : http === 429 || RATE_RE.test(t) ? "rate" : undefined;
  if (!kind) return undefined;
  const wait = waitIn(t);
  const clock = wait === undefined ? clockIn(t, now) : undefined;
  const ms = wait ?? (clock !== undefined ? clock - now : undefined);
  if (ms === undefined) return { kind, until: now + GUESS_MS[kind], estimated: true };
  return { kind, until: now + Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, ms)), estimated: clock !== undefined };
}

/**
 * Remembers a provider's limit. A later hit never shortens a wait that is already longer.
 *
 * @param mem - The memory now.
 * @param provider - The provider (executor) that hit its limit.
 * @param hit - What {@link detectLimit} found.
 * @param now - The time (ms).
 * @returns The new memory (the old one is not changed), with ended limits dropped.
 */
export function rememberLimit(mem: LimitMemory | undefined, provider: Exclude<InboxExecutor, "auto">, hit: LimitHit, now: number): LimitMemory {
  const next = pruneLimits(mem, now);
  const old = next[provider];
  next[provider] = old && old.until > hit.until ? old : { kind: hit.kind, until: hit.until, at: now, estimated: hit.estimated };
  return next;
}

/**
 * The memory without the limits that ended (and without anything that is not a well-formed entry, since the file may be
 * edited by hand).
 *
 * @param mem - The memory as saved.
 * @param now - The time (ms).
 */
export function pruneLimits(mem: unknown, now: number): LimitMemory {
  const out: LimitMemory = {};
  if (!mem || typeof mem !== "object") return out;
  for (const [k, v] of Object.entries(mem as Record<string, Partial<LimitEntry>>)) {
    if (v && typeof v.until === "number" && v.until > now && v.until - now <= MAX_WAIT_MS && (v.kind === "rate" || v.kind === "quota" || v.kind === "session")) {
      out[k as keyof LimitMemory] = { kind: v.kind, until: v.until, at: typeof v.at === "number" ? v.at : now, estimated: !!v.estimated };
    }
  }
  return out;
}

/**
 * When a provider may be tried again, or undefined when it has no remembered limit.
 *
 * @param mem - The memory.
 * @param provider - The provider.
 * @param now - The time (ms).
 */
export function limitUntil(mem: LimitMemory | undefined, provider: string, now: number): number | undefined {
  const e = mem?.[provider as keyof LimitMemory];
  return e && e.until > now ? e.until : undefined;
}

/** "HH:MM" in UTC (the PC writes its notes in UTC; the page shows the user's own time from `until`). */
const hhmmUtc = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/**
 * The rooms with the remembered limits laid over them: a provider inside its remembered wait is closed, with the reset
 * as `until` and the reason in words, however its own counters look.
 *
 * @param rooms - Each executor's room as the PC computed it.
 * @param mem - The remembered limits.
 * @param now - The time (ms).
 */
export function withLimits<R extends Partial<Record<Exclude<InboxExecutor, "auto">, ExecutorRoom>>>(rooms: R, mem: LimitMemory | undefined, now: number): R {
  const out: Partial<Record<Exclude<InboxExecutor, "auto">, ExecutorRoom>> = { ...rooms };
  for (const key of Object.keys(out) as Array<Exclude<InboxExecutor, "auto">>) {
    const until = limitUntil(mem, key, now);
    const room = out[key];
    if (until && room) out[key] = { ...room, open: false, until: Math.max(until, room.until ?? 0), reason: `hit its limit till ${hhmmUtc(until)}` };
  }
  return out as R;
}

/**
 * The decision for a task whose provider hit a limit: the usual failover over the rooms with the memory laid over them.
 * The candidates are the task's allowed set (the order for its kind, filtered by {@link failoverBlock}: sensitive and
 * security work, relays, training services, size and cost), never the provider that hit the limit, never twice the same.
 *
 * @param t - The task.
 * @param rooms - Each executor's room now.
 * @param mem - The remembered limits.
 * @param now - The time (ms).
 * @param s - The failover settings (its switch and its order).
 */
export function pickLimitFallback(t: FailoverTask, rooms: Partial<Record<Exclude<InboxExecutor, "auto">, ExecutorRoom>>, mem: LimitMemory | undefined, now: number, s: FailoverSettings = FAILOVER_DEFAULTS): FailoverDecision {
  return pickFailover(t, withLimits(rooms, mem, now), s);
}

/**
 * The note a switch writes ("GhostCLI hit its limit, switched to OpenCode Go (back at 18:00 UTC)").
 *
 * @param from - The provider's name that hit its limit.
 * @param to - The provider's name the task went to.
 * @param until - When the first one is expected back (ms), when known.
 * @param kind - What kind of limit it was (a session limit is named so).
 */
export function limitSwitchLine(from: string, to: string, until?: number, kind?: LimitKind): string {
  const what = kind === "session" ? "hit its session limit" : "hit its limit";
  return `${from} ${what}, switched to ${to}${until ? ` (back at ${hhmmUtc(until)} UTC)` : ""}`;
}

/** One line of the status the Settings row, the chat card and the connector show. */
export interface LimitStatusRow {
  provider: string;
  name: string;
  kind: LimitKind;
  until: number;
  estimated: boolean;
}

/**
 * The remembered limits as rows for the status (soonest reset first).
 *
 * @param mem - The memory.
 * @param now - The time (ms).
 * @param names - Display names of the providers.
 */
export function limitRows(mem: LimitMemory | undefined, now: number, names: Readonly<Record<string, string>>): LimitStatusRow[] {
  return Object.entries(pruneLimits(mem, now))
    .map(([provider, e]) => ({ provider, name: names[provider] ?? provider, kind: e.kind, until: e.until, estimated: e.estimated }))
    .sort((a, b) => a.until - b.until);
}
