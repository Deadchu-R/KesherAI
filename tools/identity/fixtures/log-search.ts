/** Golden cases for log_search.rs (SH3.1): log-search.ts and log-alerts.ts. Made-up data only. */
import { freshErrorPatterns, LOG_ALERT_EVERY_MS, LOG_ALERT_KEEP, logAlertNote } from "../../../packages/core/src/log-alerts.js";
import { DEFAULT_HITS, makeMatcher, MAX_CONTEXT, MAX_HITS, MAX_PATTERN_CHARS, searchEntries, type LogQuery } from "../../../packages/core/src/log-search.js";
import type { LogEntry } from "../../../packages/core/src/log-parse.js";
import type { LogPattern } from "../../../packages/core/src/log-patterns.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("const", null, [MAX_HITS, DEFAULT_HITS, MAX_CONTEXT, MAX_PATTERN_CHARS, LOG_ALERT_EVERY_MS, LOG_ALERT_KEEP]);

const texts = [
  "", "Error: the build failed", "ERROR code=42 at /tmp/x.ts:10", "warm up 3.5s", "a+b (c) [d] {e}", "שלום עולם failed", "line one\nline two", "a\rb", "tab\there", "nbsp\u00a0here", "bom\ufeffhere",
  "next\u0085line", "Kelvin \u212a and long \u017f", "snake_case-word", "אבג123", "aaaa", "foo.bar", "x<y>z", "😀 done", "end", "end\n", "STRASSE straße", "ΟΔΟΣ",
];
const patterns = [
  "error", "Failed$", "^ERROR", "^line two$", "end$", "a.b", "one.line", "\\d+", "code=\\d{2}", "\\d{2,}", "\\d{1,3}\\.\\d+s", "\\bwarm\\b", "\\bשלום", "\\w+_\\w+", "\\W+", "\\s", "a\\s+b", "\\S+", "\\D+",
  "[a-z]+=[0-9]+", "[^a-z ]{3}", "[א-ת]+\\d", "[\\d.]+s", "[+*]b", "[<>]y", "x<y>", "(foo|bar)\\.bar", "(?:ab)?c", "a+?", "a{2,3}?", "\\(c\\)", "\\[d\\]", "\\{e\\}", "k", "s", "שלום", "😀", "nbsp here",
  "a|", "[a-]", "[-a]", "\\t", "two\\n?", "a{1001}", "(?=a)", "(a)\\1", "[]", "[^]", "a{", "a**", "(", "a)", "é", "Σ", "\\q", "\\x41", "\\u0041", "[\\w]", "(a+)+", "(a*) {2}", "(?:x{2})*", "(\\)+)+", ".*.*.*", ".*.*", "x".repeat(201), "x".repeat(200), "😀".repeat(101),
];
const run = (f: () => unknown) => {
  try {
    return { ok: f() };
  } catch (err) {
    return { error: (err as Error).message };
  }
};
for (const regex of [false, true])
  for (const q of patterns) add("match", { q, regex, texts }, run(() => { const test = makeMatcher(q, regex); return texts.map((t) => test(t)); }));
add("match", { q: "tail$", regex: true, texts: [`${"a".repeat(7996)}tail and more`, `${"a".repeat(7997)}tail`] }, run(() => { const t = makeMatcher("tail$", true); return [t(`${"a".repeat(7996)}tail and more`), t(`${"a".repeat(7997)}tail`)]; }));

const levels = ["error", "warning", "info", "debug"] as const;
const entries: LogEntry[] = Array.from({ length: 40 }, (_, i) => ({
  n: i + 1,
  ...(i >= 3 && i % 3 !== 2 ? { t: 1000 + i * 10 } : {}),
  level: levels[i % 4]!,
  ...(i % 5 === 0 ? {} : { cat: i % 5 === 1 ? "" : i % 5 === 2 ? "LogBlueprint" : "net" }),
  msg: i % 7 === 0 ? `failed to open file ${i}` : `ok step ${i}`,
  ...(i % 11 === 0 ? { extra: ["at run()", `at line ${i}`] } : {}),
}));
const queries: LogQuery[] = [
  {}, { q: "   " }, { q: "failed" }, { q: " FAILED ", context: 2 }, { q: "at line" }, { q: "blueprint" }, { q: "open\\sfile \\d+$", regex: true }, { levels: ["error", "info"] }, { levels: [] },
  { cats: ["net"] }, { cats: [""] }, { since: 1100 }, { until: 1100 }, { since: 1100, until: 1200, context: 1 }, { since: 0 }, { limit: 3 }, { limit: 3.9, context: 9 }, { limit: 0 }, { limit: -5 }, { limit: 10_000, context: -1 }, { context: 0.5, q: "step" },
];
for (const query of queries) {
  const r = searchEntries(entries, query);
  const place = (e: LogEntry) => e.n - 1;
  add("search", { query }, { hits: r.hits.map((h) => [place(h.entry), h.before.map(place), h.after.map(place)]), matched: r.matched, truncated: r.truncated });
}
add("entries", null, entries);

const pattern = (id: string, count: number, level: LogPattern["level"] = "error", label?: LogPattern["label"], template = `boom ${id}`): LogPattern => ({ id, template, level, count, trend: [], rising: false, sample: "", sampleLine: 1, lines: [], ...(label ? { label } : {}) });
const seen = [pattern("a", 2), pattern("b", 9), pattern("c", 9), pattern("w", 50, "warning"), pattern("k", 7, "error", "known"), pattern("i", 7, "error", "ignore"), pattern("a", 1)];
for (const told of [undefined, [], ["a"], ["a", "a", "z"], Array.from({ length: 499 }, (_, i) => `old${i}`)]) {
  const r = freshErrorPatterns(seen, told);
  add("fresh", { patterns: seen, told: told ?? null }, { fresh: r.fresh.map((p) => p.id), told: r.told });
}
const fake = ["password", "=", "S3cret!pw99"].join("");
for (const fresh of [[pattern("a", 1)], [pattern("a", 1), pattern("b", 1), pattern("c", 1)], [], [pattern("s", 1, "error", undefined, `login with ${fake} refused`)], [pattern("l", 1, "error", undefined, "שגיאה ".repeat(60))]])
  for (const lang of ["he", "en"] as const) add("note", { patterns: fresh, lang }, logAlertNote(fresh, lang));
writeGolden("log-search", cases);
