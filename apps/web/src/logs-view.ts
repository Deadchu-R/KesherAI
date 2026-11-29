/**
 * Pure helpers of the Logs page (pages/LogsPage.tsx): the query strings it sends, the time ranges, and how a
 * pattern's trend is drawn. Kept apart from the page so they can be tested.
 */

/** The four levels the server maps every log to (core: log-parse.ts). */
export type LogLevel = "error" | "warning" | "info" | "debug";
export const LEVELS: readonly LogLevel[] = ["error", "warning", "info", "debug"];

/** The time ranges offered, and how far back each one goes (ms); "all" has no limit. */
export const RANGES = { all: 0, "15m": 15 * 60_000, "1h": 3_600_000, "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000 } as const;
export type LogRange = keyof typeof RANGES;

/** What the filters say. */
export interface LogFilters {
  q: string;
  regex: boolean;
  levels: readonly LogLevel[];
  cat: string;
  range: LogRange;
}

/**
 * The query string for GET /api/logs/search or /api/logs/patterns.
 *
 * @param source - The source's id.
 * @param f - The filters.
 * @param now - The time now (ms), for the range.
 * @param extra - More parameters (context, limit).
 */
export function logQuery(source: string, f: Partial<LogFilters>, now = Date.now(), extra: Record<string, string | number> = {}): string {
  const p = new URLSearchParams({ source });
  if (f.q?.trim()) p.set("q", f.q.trim());
  if (f.regex && f.q?.trim()) p.set("regex", "1");
  // All four levels is the same as none: no filter.
  if (f.levels && f.levels.length && f.levels.length < LEVELS.length) p.set("levels", f.levels.join(","));
  if (f.cat) p.set("cats", f.cat);
  if (f.range && f.range !== "all") p.set("since", String(now - RANGES[f.range]));
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  return p.toString();
}

/**
 * The bars of a small trend chart, as one SVG path (each bucket a bar from the bottom, scaled to the largest).
 *
 * @param trend - Counts per time slice, oldest first.
 * @param w - The chart's width.
 * @param h - Its height.
 * @returns The path's `d`, or "" when there is nothing to draw.
 */
export function trendPath(trend: readonly number[], w = 72, h = 18): string {
  const max = Math.max(0, ...trend);
  if (!trend.length || !max) return "";
  const bw = w / trend.length;
  return trend
    .map((n, i) => {
      if (!n) return "";
      const bh = Math.max(1.5, (n / max) * h);
      const x = +(i * bw + 0.5).toFixed(2);
      return `M${x} ${h}v${-+bh.toFixed(2)}h${+(bw - 1).toFixed(2)}v${+bh.toFixed(2)}z`;
    })
    .join("");
}

/**
 * A short "how long ago" for a time, in the page's language.
 *
 * @param t - The time (ms), or undefined.
 * @param he - Hebrew.
 * @param now - The time now.
 */
export function ago(t: number | undefined, he: boolean, now = Date.now()): string {
  if (t === undefined) return "—";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return he ? "עכשיו" : "just now";
  const m = Math.round(s / 60);
  if (m < 60) return he ? `לפני ${m} דק'` : `${m} min ago`;
  const hr = Math.round(m / 60);
  if (hr < 48) return he ? `לפני ${hr} שע'` : `${hr} h ago`;
  const d = Math.round(hr / 24);
  return he ? `לפני ${d} ימים` : `${d} days ago`;
}

/**
 * Turn a log line's message into a reusable pattern: numbers, hex ids, UUIDs, IP addresses and ISO times become `*`,
 * so "User 123 failed at 2026-11-29T11:00:00Z" becomes "User * failed at *". Used by "Only this" / "Hide this".
 *
 * @param msg - The raw message text.
 */
export function patternFromLine(msg: string): string {
  return msg
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, "*")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "*")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "*")
    .replace(/\b0x[0-9a-fA-F]+\b/g, "*")
    .replace(/\b\d+\b/g, "*")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Does a log message match a set of include/exclude patterns? A line matches when it contains every include pattern
 * as a substring (case-insensitive) and none of the exclude patterns. Empty lists mean "no constraint".
 *
 * @param msg - The raw message text.
 * @param include - Patterns that must all appear.
 * @param exclude - Patterns that must not appear.
 */
export function matchesPatterns(msg: string, include: readonly string[], exclude: readonly string[]): boolean {
  const lower = msg.toLowerCase();
  if (include.some((p) => !lower.includes(p.toLowerCase()))) return false;
  if (exclude.some((p) => lower.includes(p.toLowerCase()))) return false;
  return true;
}

const SAVED_FILTERS_KEY = "kesher.logs.savedFilters";

/** One saved filter: its name and the include/exclude patterns it holds. */
export interface SavedLogFilter {
  name: string;
  include: readonly string[];
  exclude: readonly string[];
}

/**
 * Read the user's saved log filters from localStorage. Returns [] on any failure (private mode, corrupt value,
 * quota) so the page keeps working without them.
 */
export function loadSavedFilters(): SavedLogFilter[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SAVED_FILTERS_KEY) : null;
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((f): f is SavedLogFilter =>
      typeof f === "object" && f !== null &&
      typeof (f as SavedLogFilter).name === "string" &&
      Array.isArray((f as SavedLogFilter).include) &&
      Array.isArray((f as SavedLogFilter).exclude),
    );
  } catch {
    return [];
  }
}

/**
 * Persist the user's saved log filters. Silently drops the write on any failure so the page never breaks because
 * of storage.
 *
 * @param filters - The full list to save (replaces what was there).
 */
export function saveSavedFilters(filters: readonly SavedLogFilter[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // Ignore: private mode, quota, or a blocked origin should not crash the page.
  }
}

/** A file size in short words (KB, MB). */
export function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
}

/**
 * Which source a link to the page asks for: `#/logs?source=<id>` or `#/logs?unreal=<project name>` (the Unreal page
 * links by name; the source's id is a hash of the project's path, which the page does not know).
 *
 * @param hash - The address's hash.
 * @param sources - The sources listed.
 * @returns The source's id, if the link names one that is there.
 */
export function linkedSource(hash: string, sources: ReadonlyArray<{ id: string; name: string; group: string }>): string | undefined {
  const i = hash.indexOf("?");
  if (i < 0) return undefined;
  const p = new URLSearchParams(hash.slice(i + 1));
  const id = p.get("source");
  if (id && sources.some((s) => s.id === id)) return id;
  const ue = p.get("unreal");
  if (ue) return sources.find((s) => s.group === "unreal" && s.name === `Unreal · ${ue}`)?.id;
  return undefined;
}
