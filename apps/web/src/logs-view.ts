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
  /** Include patterns: only lines matching at least one are shown (when non-empty). */
  include?: readonly string[];
  /** Exclude patterns: lines matching any are hidden. */
  exclude?: readonly string[];
}

/** A saved filter set, kept in localStorage under `kesher.logs.filters.<source>`. */
export interface SavedFilter {
  name: string;
  include: readonly string[];
  exclude: readonly string[];
}

/**
 * Turn a log line's message into a pattern that matches similar lines: numbers, hex ids, UUIDs,
 * timestamps and IP addresses become `*`. Used for "Only this" / "Hide this".
 *
 * @param msg - The line's message text.
 */
export function patternFromLine(msg: string): string {
 return msg
 .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, "*")
 .replace(/\b[0-9a-fA-F]{6,}\b/g, "*")
 .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "*")
 .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "*")
 .replace(/\d+(?:\.\d+)?/g, "*")
 .replace(/\s+/g, " ")
 .trim();
}

/** Escape a string so it can be used inside a RegExp without matching anything special. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a line's message passes the current include/exclude patterns. Patterns are plain
 * substrings with `*` as a wildcard (matched as `.*`). An empty include list matches everything.
 *
 * @param msg - The line's message.
 * @param include - Include patterns (all must match when non-empty).
 * @param exclude - Exclude patterns (any match hides the line).
 */
export function matchesIncludeExclude(msg: string, include: readonly string[] = [], exclude: readonly string[] = []): boolean {
 const test = (p: string) => new RegExp(escapeRe(p).replace(/\\\*/g, ".*"), "i").test(msg);
 if (include.length && !include.some(test)) return false;
 if (exclude.some(test)) return false;
 return true;
}

const SAVED_KEY = "kesher.logs.savedFilters";

/** Load saved filters from localStorage (safe: returns [] on any error). */
export function loadSavedFilters(): SavedFilter[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SAVED_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is SavedFilter => !!x && typeof x.name === "string" && Array.isArray(x.include) && Array.isArray(x.exclude)) : [];
  } catch {
    return [];
  }
}

/** Save the list of saved filters to localStorage (safe: swallows errors). */
export function saveSavedFilters(list: SavedFilter[]): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  } catch {
    // ignore quota or privacy-mode errors
  }
}

const MUTED_KEY = "kesher.logs.mutedSources";

/** The log sources the user muted ("השתק מקור"), loaded from localStorage (safe: returns [] on any error). */
export function loadMutedSources(): string[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(MUTED_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && !!x) : [];
  } catch {
    return [];
  }
}

/** Save the muted log sources to localStorage (safe: swallows errors). */
export function saveMutedSources(list: readonly string[]): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(MUTED_KEY, JSON.stringify(list));
  } catch {
    // ignore quota or privacy-mode errors
  }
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
 * Patterns in the order the Logs page shows them: the ignored-but-surging ones first, the fastest climb on top
 * (brief 06, board LogsIgnoredSurging); the rest keep their order (by count).
 *
 * @param list - The patterns as the server sent them.
 * @returns A new array.
 */
export function surgingFirst<T extends { surging?: boolean; surgeRatio?: number }>(list: readonly T[]): T[] {
  const up = list.filter((p) => p.surging).sort((a, b) => (b.surgeRatio ?? 0) - (a.surgeRatio ?? 0));
  return [...up, ...list.filter((p) => !p.surging)];
}

/**
 * The words beside the "Ignored, but surging" pill: "x3.4 vs before" / "פי 3.4 מקודם".
 *
 * @param ratio - How many times its usual rate (from the server), or undefined for an older server.
 * @param he - Hebrew.
 * @returns The text, or "" without a ratio.
 */
export function surgeText(ratio: number | undefined, he: boolean): string {
  if (!ratio) return "";
  const n = ratio.toFixed(1);
  return he ? `פי ${n} מקודם` : `x${n} vs before`;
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

/** The most logs merged into one view (the route's limit). */
export const MERGE_MAX = 5;

/**
 * The query string for GET /api/logs/merged: the same filters as {@link logQuery}, over several sources.
 *
 * @param sources - The sources' ids (at most {@link MERGE_MAX} are sent).
 * @param f - The filters.
 * @param now - The time now (ms), for the range.
 * @param extra - More parameters (limit).
 */
export function mergedQuery(sources: readonly string[], f: Partial<LogFilters>, now = Date.now(), extra: Record<string, string | number> = {}): string {
  const p = new URLSearchParams(logQuery("x", f, now, extra));
  p.delete("source");
  p.set("sources", sources.slice(0, MERGE_MAX).join(","));
  return p.toString();
}

/** A piece of a log message: plain text, or a `file:line` reference in source code. */
export type MessagePart = { text: string } | { text: string; file: string; line: number };

// A path ending in a source-file extension, then a line: `Foo.cs(12,5)` (C#, MSVC), `Foo.cpp:34` or `Foo.ts:7:3`.
const FILE_REF = /((?:[A-Za-z]:[\\/]|\/)?(?:[\w.@+-]+[\\/])*[\w.@+-]+\.(?:cs|cpp|cc|cxx|c|h|hpp|inl|ts|tsx|js|jsx|mjs|py|rs|go|java|kt|gd|lua|hlsl|cginc|usf|ush|shader))(?:\((\d{1,6})(?:,\d+)?\)|:(\d{1,6})(?::\d+)?)/g;

/**
 * Splits a log message at the source-code references in it (compiler and stack-trace lines), so the page can make
 * each one a link that opens the file at its line in the code editor on the computer.
 *
 * @param msg - The message.
 * @returns The parts in order (joined, their text is the message again).
 */
export function fileRefs(msg: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let at = 0;
  for (const m of msg.matchAll(FILE_REF)) {
    const line = Number(m[2] ?? m[3]);
    if (!line || m.index === undefined) continue;
    if (m.index > at) parts.push({ text: msg.slice(at, m.index) });
    parts.push({ text: m[0], file: m[1]!, line });
    at = m.index + m[0].length;
  }
  if (at < msg.length) parts.push({ text: msg.slice(at) });
  return parts.length ? parts : [{ text: msg }];
}

/** The part of a log pattern (GET /api/logs/patterns) the in-chat logs card reads. */
export interface LogPatternLite {
  id: string;
  template: string;
  level: LogLevel;
  count: number;
  label?: "bug" | "known" | "ignore";
  surging?: boolean;
  surgeRatio?: number;
  trend: number[];
}

/**
 * The patterns the owner ignored that are surging again, the fastest climb first.
 *
 * @param list - The patterns as the server sent them.
 */
export function ignoredSurging<T extends Pick<LogPatternLite, "label" | "surging" | "surgeRatio">>(list: readonly T[]): T[] {
  return surgingFirst(list.filter((p) => p.surging && p.label === "ignore")).filter((p) => p.surging);
}

/**
 * The most frequent patterns that are not ignored (the ones that still need a look), at most `max`, by count.
 *
 * @param list - The patterns as the server sent them.
 * @param max - How many to keep.
 */
export function topPatterns<T extends Pick<LogPatternLite, "label" | "count">>(list: readonly T[], max: number): T[] {
  return list.filter((p) => p.label !== "ignore").sort((a, b) => b.count - a.count).slice(0, Math.max(0, max));
}

/**
 * The source the in-chat card opens on: KesherAI's own log, else the first source.
 *
 * @param sources - The sources from GET /api/logs/sources.
 * @returns Its id, or "" when there are none.
 */
export function defaultLogSource(sources: ReadonlyArray<{ id: string; group: string }>): string {
  return (sources.find((s) => s.group === "kesher") ?? sources[0])?.id ?? "";
}

// ---- The Logs page's answers, read safely (2026-12-07 crash audit) ----
// The page also runs on the phone against an older PC, and a busy server may answer part of a list: every answer of
// /api/logs/* goes through one reader below, so a row never meets a missing list, a `null` text or an unknown level.

/** A log source (GET /api/logs/sources). */
export interface LogSourceRow { id: string; name: string; nameHe: string; group: "kesher" | "agents" | "engines" | "unreal" | "unity" | "added"; size?: number; modified?: number; removable?: boolean }
/** One log line. */
export interface LogEntry { n: number; t?: number; level: LogLevel; cat?: string; msg: string; extra?: string[] }
/** A search hit with the lines around it. */
export interface LogHit { entry: LogEntry; before: LogEntry[]; after: LogEntry[] }
/** GET /api/logs/search. */
export interface LogSearchResult { hits: LogHit[]; matched: number; truncated: boolean; total: number; readTruncated: boolean; cats: string[] }
/** GET /api/logs/merged. */
export interface LogMergedResult { lines: Array<{ source: string; entry: LogEntry }>; matched: number; truncated: boolean; readTruncated: boolean }
/** A pattern's label. */
export type LogLabel = "bug" | "known" | "ignore";
/** One pattern (GET /api/logs/patterns). */
export interface LogPattern { id: string; template: string; level: LogLevel; cat?: string; count: number; first?: number; last?: number; trend: number[]; rising: boolean; sample: string; label?: LogLabel; isNew?: boolean; surging?: boolean; surgeRatio?: number }

type LObj = Record<string, unknown>;
const lObj = (v: unknown): v is LObj => typeof v === "object" && v !== null && !Array.isArray(v);
const lStr = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const lNum = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const lList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const lOptNum = <K extends string>(k: K, v: unknown): { [P in K]?: number } => (typeof v === "number" && Number.isFinite(v) ? ({ [k]: v } as { [P in K]: number }) : {});
const lOptStr = <K extends string>(k: K, v: unknown): { [P in K]?: string } => (typeof v === "string" && v ? ({ [k]: v } as { [P in K]: string }) : {});
const SOURCE_GROUPS: readonly LogSourceRow["group"][] = ["kesher", "agents", "engines", "unreal", "unity", "added"];
const LABELS: readonly LogLabel[] = ["bug", "known", "ignore"];
const level = (v: unknown): LogLevel => (LEVELS.includes(v as LogLevel) ? (v as LogLevel) : "info");

/**
 * The log sources, checked (rows without an id are dropped; an unknown group shows with the added files).
 *
 * @param x - The `sources` field as it came.
 * @returns The sources.
 */
export function safeLogSources(x: unknown): LogSourceRow[] {
  return lList(x).filter(lObj).flatMap((s): LogSourceRow[] => {
    if (typeof s.id !== "string" || !s.id) return [];
    const name = lStr(s.name).trim() ? lStr(s.name) : s.id;
    return [{ id: s.id, name, nameHe: lStr(s.nameHe).trim() ? lStr(s.nameHe) : name, group: SOURCE_GROUPS.includes(s.group as LogSourceRow["group"]) ? (s.group as LogSourceRow["group"]) : "added", ...lOptNum("size", s.size), ...lOptNum("modified", s.modified), ...(s.removable === true ? { removable: true } : {}) }];
  });
}

/**
 * Log lines, checked (a line without text is shown empty; an unknown level reads as info).
 *
 * @param x - The lines as they came.
 * @returns The lines.
 */
export function safeLogEntries(x: unknown): LogEntry[] {
  return lList(x).filter(lObj).map((e) => {
    const extra = lList(e.extra).filter((l): l is string => typeof l === "string");
    return { n: lNum(e.n), ...lOptNum("t", e.t), level: level(e.level), ...lOptStr("cat", e.cat), msg: lStr(e.msg), ...(extra.length ? { extra } : {}) };
  });
}

/**
 * GET /api/logs/patterns, checked.
 *
 * @param x - The answer as it came.
 * @returns The patterns and the counts.
 */
export function safeLogPatterns(x: unknown): { patterns: LogPattern[]; total: number; readTruncated: boolean } {
  const o = lObj(x) ? x : {};
  const patterns = lList(o.patterns).filter(lObj).flatMap((p): LogPattern[] => {
    if (typeof p.id !== "string" || !p.id) return [];
    const sample = lStr(p.sample);
    return [{
      id: p.id, template: lStr(p.template, sample), level: level(p.level), ...lOptStr("cat", p.cat), count: lNum(p.count), ...lOptNum("first", p.first), ...lOptNum("last", p.last),
      trend: lList(p.trend).map((n) => lNum(n)), rising: p.rising === true, sample, ...(LABELS.includes(p.label as LogLabel) ? { label: p.label as LogLabel } : {}),
      ...(p.isNew === true ? { isNew: true } : {}), ...(p.surging === true ? { surging: true } : {}), ...lOptNum("surgeRatio", p.surgeRatio),
    }];
  });
  return { patterns, total: lNum(o.total, patterns.length), readTruncated: o.readTruncated === true };
}

/**
 * GET /api/logs/search, checked (hits without their line are dropped).
 *
 * @param x - The answer as it came.
 * @returns The result.
 */
export function safeLogSearch(x: unknown): LogSearchResult {
  const o = lObj(x) ? x : {};
  const hits = lList(o.hits).filter(lObj).flatMap((h): LogHit[] => {
    const [entry] = safeLogEntries([h.entry]);
    return entry && lObj(h.entry) ? [{ entry, before: safeLogEntries(h.before), after: safeLogEntries(h.after) }] : [];
  });
  return { hits, matched: lNum(o.matched, hits.length), truncated: o.truncated === true, total: lNum(o.total), readTruncated: o.readTruncated === true, cats: lList(o.cats).filter((c): c is string => typeof c === "string" && !!c) };
}

/**
 * GET /api/logs/merged, checked.
 *
 * @param x - The answer as it came.
 * @returns The result.
 */
export function safeLogMerged(x: unknown): LogMergedResult {
  const o = lObj(x) ? x : {};
  const lines = lList(o.lines).filter(lObj).flatMap((l) => {
    const [entry] = lObj(l.entry) ? safeLogEntries([l.entry]) : [];
    return entry ? [{ source: lStr(l.source), entry }] : [];
  });
  return { lines, matched: lNum(o.matched, lines.length), truncated: o.truncated === true, readTruncated: o.readTruncated === true };
}
