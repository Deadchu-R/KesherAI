/** Pure helpers for the usage log view on the Logs page (pages/UsageLogView.tsx; core: usage-log.ts). */
import { RANGES, type LogRange } from "./logs-view";

/** The levels the usage log has (core `UsageLevel`). */
export type UsageLevel = "info" | "warning" | "error" | "suggestion";

/** One line of the usage log as GET /api/usage-log gives it. */
export interface UsageEntry { at: number; level: UsageLevel; executor: string; model?: string; task?: string; size?: string; event: string; numbers?: Record<string, number>; why?: string }

/** One day's totals for one executor (core `UsageDay`). */
export interface UsageDay { day: string; executor: string; runs: number; requests: number; tokens: number; minutes: number; warnings: number; errors: number; suggestions: number }

/** What the person filtered by (an empty text or level means no filter). */
export interface UsageFilters { level: UsageLevel | ""; executor: string; task: string; range: LogRange }

/**
 * The query string for GET /api/usage-log.
 *
 * @param f - The filters.
 * @param now - The time now (ms), for the range.
 * @param limit - The most entries asked for.
 */
export function usageQuery(f: UsageFilters, now = Date.now(), limit = 300): string {
  const p = new URLSearchParams();
  if (f.level) p.set("level", f.level);
  if (f.executor) p.set("executor", f.executor);
  if (f.task.trim()) p.set("task", f.task.trim());
  if (f.range !== "all") p.set("since", String(now - RANGES[f.range]));
  p.set("limit", String(limit));
  return p.toString();
}

/**
 * A line's numbers as short text (`3 requests · 12.5k tokens · 4 min`), the ones that are there, in a fixed order.
 *
 * @param n - The entry's numbers.
 * @param he - Hebrew text.
 */
export function numbersText(n: Record<string, number> | undefined, he: boolean): string {
  if (!n) return "";
  const k = (v: number) => (v >= 10_000 ? `${(v / 1000).toFixed(0)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)));
  const out: string[] = [];
  if (n.requests !== undefined) out.push(he ? `${k(n.requests)} בקשות` : `${k(n.requests)} requests`);
  if (n.tokens !== undefined) out.push(he ? `${k(n.tokens)} אסימונים` : `${k(n.tokens)} tokens`);
  if (n.minutes !== undefined) out.push(he ? `${Math.round(n.minutes)} דק׳` : `${Math.round(n.minutes)} min`);
  return out.join(" · ");
}

/**
 * The entries a chat card shows: newest first, optionally only errors, at most `limit`.
 *
 * @param entries - The entries (oldest first, as the API gives them).
 * @param errorsOnly - Keep only the "error" level.
 * @param limit - The most entries shown.
 */
export function recentEntries(entries: readonly UsageEntry[], errorsOnly: boolean, limit = 8): UsageEntry[] {
  return entries.filter((e) => !errorsOnly || e.level === "error").slice(-limit).reverse();
}

/**
 * The entries as JSON text for the export button.
 *
 * @param entries - The entries to export.
 */
export function exportEntriesJson(entries: readonly UsageEntry[]): string {
  return JSON.stringify(entries, null, 2);
}

/**
 * The executors that appear in the totals and entries (for the executor picker), sorted.
 *
 * @param totals - The daily totals.
 * @param entries - The entries.
 */
export function executorsOf(totals: readonly UsageDay[], entries: readonly UsageEntry[]): string[] {
  return [...new Set([...totals.map((t) => t.executor), ...entries.map((e) => e.executor)].filter(Boolean))].sort();
}

/**
 * The period's totals per executor, for the totals row (the busiest first).
 *
 * @param totals - The daily totals (one per day and executor).
 * @returns One row per executor: its sums over the period.
 */
export function totalsByExecutor(totals: readonly UsageDay[]): Array<Omit<UsageDay, "day">> {
  const by = new Map<string, Omit<UsageDay, "day">>();
  for (const t of totals) {
    const r = by.get(t.executor) ?? { executor: t.executor, runs: 0, requests: 0, tokens: 0, minutes: 0, warnings: 0, errors: 0, suggestions: 0 };
    r.runs += t.runs;
    r.requests += t.requests;
    r.tokens += t.tokens;
    r.minutes += t.minutes;
    r.warnings += t.warnings;
    r.errors += t.errors;
    r.suggestions += t.suggestions;
    by.set(t.executor, r);
  }
  return [...by.values()].sort((a, b) => b.requests - a.requests || a.executor.localeCompare(b.executor));
}
