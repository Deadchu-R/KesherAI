/** Pure helpers for the per-provider part of the usage log view (UsageLogView.tsx; core: usage-log.ts `UsageDay`). */
import type { UsageDay } from "../usage-log-view";

/** One day's totals as GET /api/usage-log gives them now (the older fields plus finished, failed, sizes and quota). */
export type UsageDayFull = UsageDay & { finished?: number; failed?: number; inputTokens?: number; outputTokens?: number; quotaLeftPct?: number; models?: string[] };

/** The providers the page groups by, in the order shown. */
export const PROVIDERS = ["ghostcli", "opencode-go", "opencode-free", "antigravity", "gemini", "free-cloud", "local", "other"] as const;
/** One of {@link PROVIDERS}. */
export type ProviderId = (typeof PROVIDERS)[number];

/** English and Hebrew names of the providers. */
export const PROVIDER_TEXT: Record<ProviderId, [string, string]> = {
  ghostcli: ["GhostCLI", "GhostCLI"],
  "opencode-go": ["OpenCode Go", "OpenCode Go"],
  "opencode-free": ["OpenCode חינמי", "OpenCode free"],
  antigravity: ["Antigravity", "Antigravity"],
  gemini: ["Gemini", "Gemini"],
  "free-cloud": ["שירותי ענן חינמיים", "Free cloud services"],
  local: ["מודל מקומי", "Local model"],
  other: ["אחר", "Other"],
};

/**
 * Which provider a day's totals belong to, from the executor name and the models seen.
 *
 * @param executor - The executor (opencode, antigravity, gemini, local, ghostcli, ...).
 * @param models - The models seen (`provider/model` when known).
 */
export function providerOf(executor: string, models: readonly string[] = []): ProviderId {
  const x = executor.toLowerCase();
  const m = models.join(" ").toLowerCase();
  if (x.includes("ghost")) return "ghostcli";
  if (x.includes("antigravity")) return "antigravity";
  if (x.includes("opencode")) return /opencode-go|\bgo\//.test(`${x} ${m}`) ? "opencode-go" : "opencode-free";
  if (x.includes("local") || x.includes("ollama") || x.includes("llama")) return "local";
  if (x.includes("gemini")) return "gemini";
  if (/openrouter|groq|cerebras|mistral|cloud|free/.test(x)) return "free-cloud";
  return "other";
}

/** One provider's totals for one day. */
export interface ProviderDay { day: string; runs: number; finished: number; failed: number; minutes: number; requests: number; inputTokens: number; outputTokens: number; quotaLeftPct?: number }

/** A provider with its days (newest first) and its sums over them. */
export interface ProviderRow extends ProviderDay { provider: ProviderId; days: ProviderDay[] }

/**
 * Groups the daily totals by provider (the busiest first); the row's `quotaLeftPct` is the newest day's that has one.
 *
 * @param totals - The daily totals per executor.
 */
export function byProvider(totals: readonly UsageDayFull[]): ProviderRow[] {
  const rows = new Map<ProviderId, Map<string, ProviderDay>>();
  for (const t of totals) {
    const p = providerOf(t.executor, t.models);
    const days = rows.get(p) ?? new Map<string, ProviderDay>();
    const d = days.get(t.day) ?? { day: t.day, runs: 0, finished: 0, failed: 0, minutes: 0, requests: 0, inputTokens: 0, outputTokens: 0 };
    d.runs += t.runs;
    d.finished += t.finished ?? 0;
    d.failed += t.failed ?? 0;
    d.minutes += t.minutes;
    d.requests += t.requests;
    d.inputTokens += t.inputTokens ?? 0;
    d.outputTokens += t.outputTokens ?? 0;
    if (t.quotaLeftPct !== undefined) d.quotaLeftPct = t.quotaLeftPct;
    days.set(t.day, d);
    rows.set(p, days);
  }
  const out: ProviderRow[] = [];
  for (const [provider, map] of rows) {
    const days = [...map.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
    const sum: ProviderRow = { provider, days, day: "", runs: 0, finished: 0, failed: 0, minutes: 0, requests: 0, inputTokens: 0, outputTokens: 0, quotaLeftPct: days.find((d) => d.quotaLeftPct !== undefined)?.quotaLeftPct };
    for (const d of days) {
      sum.runs += d.runs;
      sum.finished += d.finished;
      sum.failed += d.failed;
      sum.minutes += d.minutes;
      sum.requests += d.requests;
      sum.inputTokens += d.inputTokens;
      sum.outputTokens += d.outputTokens;
    }
    out.push(sum);
  }
  return out.sort((a, b) => b.requests - a.requests || PROVIDERS.indexOf(a.provider) - PROVIDERS.indexOf(b.provider));
}

/**
 * The request counts of the last 7 days ending today (oldest first), zero where a day has no entry.
 *
 * @param days - The provider's days.
 * @param now - The time now (ms).
 */
export function weekBars(days: readonly ProviderDay[], now = Date.now()): Array<{ day: string; requests: number }> {
  const by = new Map(days.map((d) => [d.day, d.requests]));
  const out: Array<{ day: string; requests: number }> = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(now - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day, requests: by.get(day) ?? 0 });
  }
  return out;
}
