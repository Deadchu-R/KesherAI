/**
 * The usage log page's pure helpers (no React, no network): filtering its entries, one totals row per day, and the
 * most frequent failure reasons for the "Suggestions" strip. The page (pages/UsageLogPage.tsx) only renders them.
 */

/** One line of the usage log (packages/core UsageLog). */
export interface UsageLogEntry {
  /** Time (ms since epoch). */
  at: number;
  level: "info" | "warning" | "error" | "suggestion";
  /** The executor: local, ghostcli, opencode-go, gemini, antigravity, claude… */
  executor: string;
  model?: string;
  task?: string;
  event: string;
  numbers?: Record<string, number>;
  why?: string;
}

/** The page's filters (all optional: an unset filter shows everything). */
export interface UsageLogFilters {
  level?: string;
  executor?: string;
  task?: string;
  /** Free text, matched case-insensitively in the line's text. */
  text?: string;
}

/** The executors as a filter list, in the order the task named them. */
export const EXECUTORS: readonly string[] = ["local", "ghostcli", "opencode-go", "gemini", "antigravity", "claude"];

/** The levels as a filter list (the order they are shown in). */
export const LEVELS: readonly string[] = ["info", "warning", "error", "suggestion"];

/**
 * The searchable text of one entry: its reason, event, executor, model and task.
 *
 * @param e - The entry.
 */
export function entryText(e: UsageLogEntry): string {
  return [e.why ?? "", e.event, e.executor, e.model ?? "", e.task ?? ""].join(" ").toLowerCase();
}

/**
 * Filters the entries and returns them newest first (the API returns oldest first).
 *
 * @param entries - The log lines as they came from the API.
 * @param f - The filters; an empty value means "all".
 * @returns The matching lines, newest first.
 */
export function filterEntries(entries: readonly UsageLogEntry[], f: UsageLogFilters): UsageLogEntry[] {
  const text = f.text?.trim().toLowerCase();
  const task = f.task?.trim();
  return entries
    .filter((e) => {
      if (f.level && f.level !== "all" && e.level !== f.level) return false;
      if (f.executor && f.executor !== "all" && e.executor !== f.executor) return false;
      if (task && e.task !== task) return false;
      if (text && !entryText(e).includes(text)) return false;
      return true;
    })
    .slice()
    .sort((a, b) => b.at - a.at);
}

/** One day's totals for the totals row. */
export interface UsageDayTotal {
  /** The day (YYYY-MM-DD). */
  day: string;
  /** How many lines the day has. */
  calls: number;
  /** Sum of the runs' requests, when known. */
  requests: number;
  /** Sum of the runs' tokens (in + out), when known. */
  tokens: number;
  warnings: number;
  errors: number;
  /** The day's failed runs (error-level run-end lines). */
  failures: number;
}

/**
 * Totals per day over the (already filtered) entries: calls, requests, tokens, warnings, errors and failed runs.
 *
 * @param entries - The filtered log lines.
 * @returns One row per day, newest day first.
 */
export function dailyTotals(entries: readonly UsageLogEntry[]): UsageDayTotal[] {
  const days = new Map<string, UsageDayTotal>();
  for (const e of entries) {
    const day = new Date(e.at).toISOString().slice(0, 10);
    const d = days.get(day) ?? { day, calls: 0, requests: 0, tokens: 0, warnings: 0, errors: 0, failures: 0 };
    d.calls++;
    if (e.event === "run-end") {
      d.requests += e.numbers?.requests ?? 0;
      d.tokens += e.numbers?.tokens ?? 0;
      if (e.level === "error") d.failures++;
    }
    if (e.level === "warning") d.warnings++;
    if (e.level === "error") d.errors++;
    days.set(day, d);
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** One frequent failure reason for the Suggestions strip. */
export interface TopReason {
  /** The reason (the entry's `why`). */
  reason: string;
  /** How many times it happened. */
  count: number;
}

/**
 * The most frequent failure reasons (an error or warning line's `why`), for the "Suggestions" strip.
 * The same reason is matched after lowercasing and trimming, so small case differences count together.
 *
 * @param entries - The filtered log lines.
 * @param howMany - How many reasons to return (default 3).
 * @returns Up to `howMany` reasons, most frequent first; ties keep the newest one.
 */
export function topReasons(entries: readonly UsageLogEntry[], howMany = 3): TopReason[] {
  const byReason = new Map<string, { reason: string; count: number; last: number }>();
  for (const e of entries) {
    if (e.level !== "error" && e.level !== "warning") continue;
    const reason = e.why?.trim();
    if (!reason) continue;
    const key = reason.toLowerCase();
    const cur = byReason.get(key);
    if (cur) {
      cur.count++;
      if (e.at > cur.last) cur.last = e.at;
    } else byReason.set(key, { reason, count: 1, last: e.at });
  }
  return [...byReason.values()]
    .sort((a, b) => (b.count - a.count) || (b.last - a.last))
    .slice(0, Math.max(0, howMany))
    .map(({ reason, count }) => ({ reason, count }));
}
