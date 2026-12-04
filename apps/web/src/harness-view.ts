/**
 * Turns the model test's result (GET /api/models/harness) into the rows the dialog shows. Pure, so the wording and
 * the colours are tested without a browser.
 */

/** What the server's `HarnessResult` carries (the parts the page shows). */
export interface HarnessResultView {
  model: string;
  speed: Array<{ contextTokens: number; ppTps: number; tgTps: number; firstVisibleMs: number; totalMs: number }>;
  json: { passed: number; total: number };
  hebrew: Array<{ axis: string; ok: boolean }>;
  spill?: { peakGb: number; limitGb: number; ok: boolean };
}

/** One line of the result: a label, a value and how it looks (good / warn / bad). */
export interface HarnessRow {
  key: string;
  /** Hebrew label, English label. */
  he: string;
  en: string;
  value: string;
  tone: "good" | "warn" | "bad";
}

/** `8192` -> `8K`, `512` -> `512`. */
const ctxLabel = (n: number): string => (n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));

/**
 * The rows for a finished test.
 *
 * @param r - The result.
 * @returns Speed per context first, then tool calls, Hebrew and video memory (only when it was measured).
 */
export function harnessRows(r: HarnessResultView): HarnessRow[] {
  const rows: HarnessRow[] = r.speed.map((s) => ({
    key: `speed-${s.contextTokens}`,
    he: `מהירות בהקשר ${ctxLabel(s.contextTokens)}`,
    en: `Speed at ${ctxLabel(s.contextTokens)} context`,
    value: `${s.ppTps} / ${s.tgTps} tok/s · ${(s.firstVisibleMs / 1000).toFixed(1)} s`,
    tone: s.tgTps >= 15 ? "good" : s.tgTps >= 6 ? "warn" : "bad",
  }));
  const jsonShare = r.json.total ? r.json.passed / r.json.total : 0;
  rows.push({ key: "json", he: "קריאות כלים (JSON)", en: "Tool calls (JSON)", value: `${r.json.passed} / ${r.json.total}`, tone: jsonShare >= 0.9 ? "good" : jsonShare >= 0.6 ? "warn" : "bad" });
  const hebOk = r.hebrew.filter((h) => h.ok).length;
  rows.push({ key: "hebrew", he: "עברית", en: "Hebrew", value: `${hebOk} / ${r.hebrew.length}`, tone: r.hebrew.length && hebOk === r.hebrew.length ? "good" : hebOk >= Math.ceil(r.hebrew.length / 2) ? "warn" : "bad" });
  if (r.spill) rows.push({ key: "spill", he: "זיכרון הכרטיס", en: "Video memory", value: `${r.spill.peakGb} / ${r.spill.limitGb} GB`, tone: r.spill.ok ? "good" : "bad" });
  return rows;
}
