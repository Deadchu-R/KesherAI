/**
 * Source-level "AI slop" detector for the web app, modelled on the eight checks of the unslop-anything skill
 * (npm `unslop-anything`, MIT): each check scores 0-3, total out of 24. It reads CSS and TSX text only (no browser),
 * so it runs in CI and in a self-work chat; the rendered 390/1280 px look is `scripts/ui-overflow-check.mjs`.
 * Report-only: it never changes a file.
 */

/** One source file given to the detector (path relative to apps/web/src, forward slashes). */
export interface SourceFile {
  path: string;
  text: string;
}

/** One place a check matched. */
export interface Finding {
  check: CheckId;
  path: string;
  line: number;
  snippet: string;
}

/** The eight checks, in report order. */
export type CheckId =
  | "gradients"
  | "sparkles"
  | "nested-cards"
  | "invented-stats"
  | "touch-targets"
  | "silent-states"
  | "website-on-phone"
  | "raw-values";

/** A check's score: 3 = clean, 0 = many findings. */
export interface CheckScore {
  check: CheckId;
  findings: number;
  score: number;
}

/** The whole run: per-check scores, total out of 24, and every finding. */
export interface Report {
  total: number;
  max: 24;
  checks: CheckScore[];
  findings: Finding[];
}

/**
 * Gradients that carry information and stay: loading shimmer, scroll-edge fades, masks, dot grids of a canvas,
 * checkerboards behind transparent pictures, conic progress rings, a colour scale's legend and status glyphs.
 */
const GRADIENT_OK = /shimmer|skeleton|fade|mask|scroll-edge|legend|task-mark|conic-gradient|repeating-|1px, transparent/i;
/** Emoji that read as "made by an AI generator" when used as decoration. */
const SPARKLE = /[✨\u{1F680}\u{1F31F}\u{1F4AB}\u{1FA84}]/u;
/** Marketing numbers with no source: "10x faster", "99.9%", "1M+ users". */
const STAT = /["'>`][^"'<`]*\b(\d{2,}x (?:faster|better|more)|\d{2}\.\d%|\d+(?:k|K|M)\+ (?:users|people|downloads))/;
/** Interactive selectors whose height or width should be a finger size on a phone. */
const TAPPABLE = /(^|[\s,>+~])(button|\.btn|\.chip|\.icon-btn|\[role=["']?button)/;

/** Thresholds per check: findings up to [a] score 2, up to [b] score 1, more score 0 (none scores 3). */
const BANDS: Record<CheckId, [number, number]> = {
  gradients: [3, 10],
  sparkles: [2, 6],
  "nested-cards": [3, 10],
  "invented-stats": [1, 3],
  "touch-targets": [5, 20],
  "silent-states": [10, 40],
  "website-on-phone": [3, 10],
  "raw-values": [100, 400],
};

/** Order of the checks in the report. */
export const CHECKS = Object.keys(BANDS) as CheckId[];

/** The 0-3 score for a number of findings of one check. */
export function band(check: CheckId, findings: number): number {
  const [a, b] = BANDS[check];
  if (findings === 0) return 3;
  if (findings <= a) return 2;
  if (findings <= b) return 1;
  return 0;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** CSS rules as selector + body with the line the body starts on (comments removed, @media blocks flattened). */
export function cssRules(text: string): { selector: string; body: string; line: number }[] {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "));
  const out: { selector: string; body: string; line: number }[] = [];
  const re = /([^{};]+)\{([^{}]*)\}/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const selector = m[1] ?? "";
    out.push({ selector: selector.trim(), body: m[2] ?? "", line: lineAt(clean, m.index + selector.length) });
  }
  return out;
}

function px(body: string, prop: string): number | undefined {
  const m = new RegExp("(?:^|[;\\s])" + prop + "\\s*:\\s*(\\d+(?:\\.\\d+)?)px", "i").exec(body);
  return m ? Number(m[1]) : undefined;
}

function cssFindings(file: SourceFile): Finding[] {
  const out: Finding[] = [];
  const add = (check: CheckId, line: number, snippet: string) =>
    out.push({ check, path: file.path, line, snippet: snippet.trim().slice(0, 120) });
  for (const rule of cssRules(file.text)) {
    const { selector, body, line } = rule;
    if (/gradient\(/.test(body) && !GRADIENT_OK.test(selector + body)) add("gradients", line, selector);
    // A card class inside another card class: two framed boxes in one.
    if (/\.[\w-]*card[\w-]*[^,{]*\s+\.[\w-]*card\b/.test(selector) && /(border|box-shadow)\s*:/.test(body) && !/none/.test(body)) {
      add("nested-cards", line, selector);
    }
    if (TAPPABLE.test(selector)) {
      const h = px(body, "height") ?? px(body, "min-height");
      const w = px(body, "width");
      if ((h !== undefined && h < 32) || (w !== undefined && w < 32 && h === undefined)) add("touch-targets", line, selector);
    }
    const width = px(body, "width") ?? px(body, "min-width");
    if (width !== undefined && width > 390 && !/max-width/.test(body) && !/@media|print/.test(selector)) {
      add("website-on-phone", line, selector + " " + width + "px");
    }
    const raw = body.match(/(?:font-size|border-radius)\s*:\s*\d+(?:\.\d+)?px/g);
    if (raw) for (const r of raw) add("raw-values", line, selector + " { " + r + " }");
  }
  return out;
}

function tsxFindings(file: SourceFile): Finding[] {
  const out: Finding[] = [];
  const lines = file.text.split("\n");
  lines.forEach((text, i) => {
    const add = (check: CheckId) => out.push({ check, path: file.path, line: i + 1, snippet: text.trim().slice(0, 120) });
    if (/^\s*(\/\/|\*|\/\*)/.test(text)) return;
    if (SPARKLE.test(text)) add("sparkles");
    if (STAT.test(text)) add("invented-stats");
    if (/\.catch\(\(\)\s*=>\s*(\{\s*\}|undefined|null)\)/.test(text) || /catch\s*(\(\w*\))?\s*\{\s*\}/.test(text)) add("silent-states");
  });
  return out;
}

/** Runs every check over the files and scores them. Test files are ignored. */
export function detect(files: SourceFile[]): Report {
  const findings: Finding[] = [];
  for (const file of files) {
    if (/\.test\.tsx?$/.test(file.path)) continue;
    if (file.path.endsWith(".css")) findings.push(...cssFindings(file));
    else if (/\.tsx?$/.test(file.path)) findings.push(...tsxFindings(file));
  }
  const checks = CHECKS.map(check => {
    const n = findings.filter(f => f.check === check).length;
    return { check, findings: n, score: band(check, n) };
  });
  return { total: checks.reduce((s, c) => s + c.score, 0), max: 24, checks, findings };
}

/** A short Markdown report: the score table and the first findings of each check. */
export function formatReport(report: Report, perCheck = 5): string {
  const rows = report.checks.map(c => `| ${c.check} | ${c.findings} | ${c.score}/3 |`);
  const out = [`Score: ${report.total}/${report.max}`, "", "| check | findings | score |", "|---|---|---|", ...rows];
  for (const c of report.checks) {
    const list = report.findings.filter(f => f.check === c.check).slice(0, perCheck);
    if (!list.length) continue;
    out.push("", `${c.check}:`);
    for (const f of list) out.push(`- ${f.path}:${f.line} ${f.snippet}`);
  }
  return out.join("\n");
}
