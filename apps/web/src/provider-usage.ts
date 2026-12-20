/**
 * The Provider usage page's logic (ProviderUsage.tsx): what each provider has left per window, when it fills again, and
 * its recent failures by side (the provider's limit, our own guard, the model). No second source of truth: the quota
 * rows are the same snapshot the hub page and the connector's `kesher_quotas` show (provider-quotas.ts, read on the PC
 * from GET /api/provider-quotas), and the failures are the "Why tasks fail" summary (GET /api/task-inbox/failures).
 *
 * No React and no network here, so it is tested on its own.
 */
import { cleanProviderQuotas, shareLeft, type FailureCode, type FailureSide, type FailureSummary, type ProviderQuota, type QuotaBar } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/**
 * Today's reported tokens in a short form ("1.2K", "3.4M").
 *
 * @param n - Tokens the provider reported today.
 * @returns "1,234 tokens today" in both languages, or undefined when the provider reported none.
 */
export function tokensToday(n: number | undefined): Words | undefined {
  if (!n || n <= 0) return undefined;
  const short = n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
  return { he: `${short} טוקנים היום`, en: `${short} tokens today` };
}

/** A count in a short form ("1.2K", "3.4M"). */
const short = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n));

/**
 * Today's cache reads and the 7-day total of every Claude Code user on this PC (r-20261220-72).
 *
 * @param q - The Claude row (`cacheReadToday`, `week`).
 * @returns One line in both languages, or undefined when the row has neither.
 */
export function weekWords(q: Pick<ProviderQuota, "cacheReadToday" | "week">): Words | undefined {
  const parts: Words[] = [];
  if (q.cacheReadToday) parts.push({ he: `${short(q.cacheReadToday)} קריאות מטמון היום`, en: `${short(q.cacheReadToday)} cache reads today` });
  if (q.week) parts.push({ he: `7 ימים במחשב: ${short(q.week.tokens)} טוקנים + ${short(q.week.cacheRead)} מטמון`, en: `7 days on this PC: ${short(q.week.tokens)} tokens + ${short(q.week.cacheRead)} cache` });
  return parts.length ? { he: parts.map((p) => p.he).join(" · "), en: parts.map((p) => p.en).join(" · ") } : undefined;
}

/**
 * The Batch API row's cost line (r-20261205-236): tokens sent through batches and the estimated saving (about 50%).
 *
 * @param q - A row (`batchTokens`, `batchSavedUsd`).
 * @returns One line in both languages, or undefined when the row is not the Batch API's.
 */
export function batchWords(q: Pick<ProviderQuota, "batchTokens" | "batchSavedUsd">): Words | undefined {
  if (q.batchTokens === undefined) return undefined;
  const usd = (q.batchSavedUsd ?? 0).toFixed(2);
  return { he: `Batch: ${short(q.batchTokens)} טוקנים · נחסכו כ-$${usd} מול מחיר רגיל (כ-50%)`, en: `Batch: ${short(q.batchTokens)} tokens · saved about $${usd} vs the normal price (about 50%)` };
}

/** The surface data kind the `provider_usage` chat tool sets. */
export const USAGE_DATA_KIND = "provider-usage";

/** What the page shows: the quota rows, the failures of the last days (when known) and when it was read. */
export interface UsageData {
  items: ProviderQuota[];
  failures?: FailureSummary;
  /** When the numbers were read (ms). */
  at: number;
}

/** Words in Hebrew and English. */
export interface Words {
  he: string;
  en: string;
}

/** One bar as the page writes it. */
export interface BarView {
  label: Words;
  /** Share left, 0..100 (for the meter), when known. */
  pct?: number;
  /** "12 of 30 left" / "45% left" / "used 4". */
  left: Words;
  /** "fills again in 2h 10m", when the reset time is known. */
  reset?: Words;
  /** "At this pace it runs out in 2h, before it fills again", only when that happens before the refill. */
  burn?: Words;
}

/** The failure sides the page counts per provider (the user's own stops are not a provider's fault). */
export const USAGE_SIDES: readonly FailureSide[] = ["provider", "ours", "model"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SIDES: readonly FailureSide[] = ["ours", "provider", "model", "user", "unknown"];

/** @returns `v` as a count of every side (missing or bad numbers are 0), or undefined when it is not an object. */
function sides(v: unknown): Record<FailureSide, number> | undefined {
  if (!isObj(v)) return undefined;
  const out = { ours: 0, provider: 0, model: 0, user: 0, unknown: 0 };
  for (const s of SIDES) out[s] = typeof v[s] === "number" && Number.isFinite(v[s]) ? Math.max(0, Math.round(v[s] as number)) : 0;
  return out;
}

/**
 * Checks a failure summary before the page shows it (only the parts the page reads; anything else is dropped).
 *
 * @param raw - The API's answer or the tool's saved data.
 * @returns The summary, or undefined when it is not one.
 */
export function parseFailures(raw: unknown): FailureSummary | undefined {
  if (!isObj(raw) || typeof raw.days !== "number" || typeof raw.total !== "number") return undefined;
  const bySide = sides(raw.bySide);
  if (!bySide) return undefined;
  const byExecutor = (Array.isArray(raw.byExecutor) ? raw.byExecutor : [])
    .filter((e): e is Record<string, unknown> => isObj(e) && typeof e.executor === "string" && typeof e.total === "number")
    .slice(0, 24)
    .map((e) => ({ executor: String(e.executor).slice(0, 40), total: Math.max(0, Math.round(Number(e.total))), bySide: sides(e.bySide) ?? { ours: 0, provider: 0, model: 0, user: 0, unknown: 0 }, topCode: (typeof e.topCode === "string" ? e.topCode : "unknown") as FailureSummary["byExecutor"][number]["topCode"] }));
  return { days: raw.days, total: Math.max(0, Math.round(raw.total)), bySide, byCode: [], top: [], byExecutor };
}

/**
 * Checks the page's data (the API's answers or the chat tool's `surface.data`) with the same strict cleaner the hub uses.
 *
 * @param raw - `{ items, failures?, at }`.
 * @returns The data, or undefined when it holds no quota rows.
 */
export function parseUsage(raw: unknown): UsageData | undefined {
  if (!isObj(raw) || !Array.isArray(raw.items)) return undefined;
  const items = cleanProviderQuotas(raw.items);
  const failures = parseFailures(raw.failures);
  return { items, ...(failures ? { failures } : {}), at: typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : 0 };
}

/** Warn for assignment target `to` using the latest quota rows in `items`. */
export function presetHint(to: string, items: readonly Pick<ProviderQuota, "id" | "state">[]): Words | undefined {
  if (to !== "codex" && to !== "claude-code") return undefined;
  const codex = to === "codex";
  const state = items.find((q) => q.id === (codex ? "codex" : "claude"))?.state;
  if (state !== "low" && state !== "out") return undefined;
  const alternative = items.some((q) => q.id === (codex ? "claude" : "codex") && q.state === "ok")
    ? (codex ? "Claude Code" : "Codex") : undefined;
  return {
    he: (state === "low" ? "המכסה כמעט נגמרה." : "המכסה נגמרה.") + (alternative ? ` אפשר לבחור ב־${alternative}.` : ""),
    en: (state === "low" ? "Near usage limit." : "Usage limit reached.") + (alternative ? ` Try ${alternative}.` : ""),
  };
}

/**
 * A wait in short words: "now", "in 40m", "in 3h 5m", "in 2d 4h".
 *
 * @param at - When (ms).
 * @param now - The time now (ms).
 * @returns Hebrew and English.
 */
export function inWords(at: number, now: number): Words {
  const min = Math.ceil((at - now) / 60_000);
  if (min <= 0) return { he: "עכשיו", en: "now" };
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d) return { he: `בעוד ${d} י׳${h ? ` ${h} ש׳` : ""}`, en: `in ${d}d${h ? ` ${h}h` : ""}` };
  if (h) return { he: `בעוד ${h} ש׳${m ? ` ${m} ד׳` : ""}`, en: `in ${h}h${m ? ` ${m}m` : ""}` };
  return { he: `בעוד ${m} ד׳`, en: `in ${m}m` };
}

/** The window labels the snapshot uses, in words (a model group's name stays as it is). */
const WINDOW: Record<string, Words> = {
  day: { he: "היום", en: "Today" },
  week: { he: "השבוע", en: "This week" },
  "5h": { he: "חלון 5 שעות", en: "5-hour window" },
};

/**
 * A bar's label in words.
 *
 * @param label - The snapshot's label (`day`, `week`, `5h`, or a model group).
 * @returns Hebrew and English.
 */
export function barLabel(label: string): Words {
  return WINDOW[label] ?? { he: label, en: label };
}

/**
 * One bar in words: what is left in its window and when it fills again.
 *
 * @param b - The bar.
 * @param now - The time now (ms).
 * @returns The bar's view.
 */
export function barView(b: QuotaBar, now: number): BarView {
  const share = shareLeft(b);
  const pct = share === undefined ? undefined : Math.round(Math.min(1, Math.max(0, share)) * 100);
  let left: Words;
  if (typeof b.used === "number" && typeof b.limit === "number") {
    const n = Math.max(0, b.limit - b.used);
    left = { he: `נשארו ${n} מתוך ${b.limit}`, en: `${n} of ${b.limit} left` };
  } else if (pct !== undefined) left = { he: `נשארו ${pct}%`, en: `${pct}% left` };
  else if (typeof b.used === "number") left = { he: `נוצלו ${b.used}`, en: `${b.used} used` };
  else left = { he: "לא ידוע", en: "unknown" };
  const fills = typeof b.resetAt === "number" && b.resetAt > now ? inWords(b.resetAt, now) : undefined;
  const out = typeof b.outAt === "number" && b.outAt > now && (typeof b.resetAt !== "number" || b.outAt < b.resetAt) ? inWords(b.outAt, now) : undefined;
  return { label: barLabel(b.label), ...(pct !== undefined ? { pct } : {}), left, ...(fills ? { reset: { he: `מתמלא ${fills.he}`, en: `fills again ${fills.en}` } } : {}), ...(out ? { burn: { he: `בקצב הזה יאזל ${out.he}${fills ? " לפני המילוי" : ""}`, en: `At this pace it runs out ${out.en}${fills ? ", before it fills again" : ""}` } } : {}) };
}

/**
 * A provider's failures of the summary's window, by side.
 *
 * @param sum - The failure summary.
 * @param id - The quota row's id (the same as its executor's: `antigravity`, `gemini-code`, …).
 * @returns The counts of {@link USAGE_SIDES} and the top code, or undefined when it has none.
 */
export function failuresOf(sum: FailureSummary | undefined, id: string): { bySide: Record<FailureSide, number>; total: number; topCode: FailureCode } | undefined {
  const e = sum?.byExecutor.find((x) => x.executor === id);
  return e && USAGE_SIDES.some((s) => e.bySide[s] > 0) ? { bySide: e.bySide, total: e.total, topCode: e.topCode } : undefined;
}

/**
 * The failures of executors that have no quota row (so no failure is hidden).
 *
 * @param data - The page's data.
 * @returns Their lines, most failures first.
 */
export function otherFailures(data: UsageData): FailureSummary["byExecutor"] {
  const ids = new Set(data.items.map((q) => q.id));
  return (data.failures?.byExecutor ?? []).filter((e) => !ids.has(e.executor) && USAGE_SIDES.some((s) => e.bySide[s] > 0));
}

/**
 * The card's one line: how many providers are out or low.
 *
 * @param items - The quota rows.
 * @returns Hebrew and English.
 */
export function usageLine(items: readonly ProviderQuota[]): Words {
  const out = items.filter((q) => q.state === "out").length;
  const low = items.filter((q) => q.state === "low").length;
  if (!out && !low) return { he: `${items.length} ספקים, לכולם נשאר מקום`, en: `${items.length} providers, all with room left` };
  return { he: `${out} נגמרו · ${low} כמעט נגמרו`, en: `${out} out · ${low} low` };
}

/** @returns The usage item a successful `provider_usage` step made (data kept as JSON), or undefined. */
export function usageFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "provider_usage" || !ok || extra?.surface?.kind !== USAGE_DATA_KIND) return undefined;
  const d = parseUsage(extra.surface.data);
  return d ? { kind: USAGE_DATA_KIND, id: `usage-${d.at}`, title: "Provider usage", data: JSON.stringify(d) } : undefined;
}
