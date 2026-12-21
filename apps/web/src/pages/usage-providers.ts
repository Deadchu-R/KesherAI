/** Pure helpers for the per-provider usage totals and the 7-day chart (pages/UsageLogView.tsx; core usage-log.ts). */
import type { UsageDay as BaseDay } from "../usage-log-view";

/** A daily total as the server gives it (the newer fields may be missing from an older server). */
export type UsageDay = BaseDay & Partial<{ finished: number; failed: number; inputTokens: number; outputTokens: number; quotaLeftPct: number }>;

/** One provider's row: sums over the period and the daily request counts for the chart. */
export interface ProviderRow { provider: string; runs: number; finished: number; failed: number; requests: number; minutes: number; inputTokens: number; outputTokens: number; quotaLeftPct?: number; days: number[] }

/** The providers the page lists, with the words that put an executor under them (checked in this order). */
const PROVIDERS: ReadonlyArray<{ id: string; match: RegExp }> = [
  { id: "GhostCLI", match: /ghost/i },
  { id: "OpenCode free", match: /opencode.*free|free.*opencode/i },
  { id: "OpenCode Go", match: /opencode/i },
  { id: "Antigravity", match: /antigravity/i },
  { id: "Gemini", match: /gemini/i },
  { id: "Local model", match: /local|llama|gguf/i },
  { id: "Free cloud", match: /free|openrouter|groq|cerebras/i },
];

/**
 * The provider an executor belongs to (the first that matches; the executor name itself when none).
 *
 * @param executor - The executor name in the log.
 */
export function providerOf(executor: string): string {
  return PROVIDERS.find((p) => p.match.test(executor))?.id ?? executor;
}

/**
 * The last `n` day keys up to `today`, oldest first.
 *
 * @param today - A `YYYY-MM-DD` day.
 * @param n - How many days.
 */
export function lastDays(today: string, n = 7): string[] {
  const t = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(t - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

/**
 * Totals per provider over the period, with the last 7 days of requests (runs when a day has no request count).
 *
 * @param totals - The daily totals per executor.
 * @param today - The day the chart ends on.
 */
export function totalsByProvider(totals: readonly UsageDay[], today: string): ProviderRow[] {
  const keys = lastDays(today);
  const by = new Map<string, ProviderRow>();
  const quotaDay = new Map<string, string>();
  for (const t of totals) {
    const id = providerOf(t.executor);
    const r = by.get(id) ?? { provider: id, runs: 0, finished: 0, failed: 0, requests: 0, minutes: 0, inputTokens: 0, outputTokens: 0, days: keys.map(() => 0) };
    r.runs += t.runs;
    r.finished += t.finished ?? 0;
    r.failed += t.failed ?? 0;
    r.requests += t.requests;
    r.minutes += t.minutes;
    r.inputTokens += t.inputTokens ?? 0;
    r.outputTokens += t.outputTokens ?? 0;
    if (t.quotaLeftPct !== undefined && t.day >= (quotaDay.get(id) ?? "")) {
      quotaDay.set(id, t.day);
      r.quotaLeftPct = t.quotaLeftPct;
    }
    const i = keys.indexOf(t.day);
    if (i >= 0) r.days[i]! += t.requests || t.runs;
    by.set(id, r);
  }
  return [...by.values()].sort((a, b) => b.requests - a.requests || a.provider.localeCompare(b.provider));
}
