/**
 * The every-5-releases security and performance audit (research: "A repeatable security and performance audit",
 * gemini 2026-12-03). Six gates, each judged from the JSON a tool already wrote: Semgrep (`--json`), CodeQL (SARIF),
 * the dependency audit (`pnpm audit --prod --json`, judged by `checkAudit`), the web bundle (file sizes against a
 * budget), Lighthouse (the LHR JSON) and k6 (`--summary-export`). Pure functions over already-read data;
 * `packages/core/src/five-release-audit-cli.ts` reads the files and writes the report. A gate whose tool output is
 * missing is `skipped`; in strict mode (the CI workflow) a skipped gate fails the run, so a broken step cannot pass
 * silently.
 */
import { checkAudit, parseAuditIgnore } from "./audit-check.js";

/** How a gate ended. */
export type FiveReleaseGateStatus = "pass" | "fail" | "skipped";

/** One gate's result in the report. */
export interface FiveReleaseGate {
  /** Stable key: `semgrep`, `codeql`, `npm-audit`, `bundle`, `lighthouse` or `k6`. */
  id: string;
  /** Short English name for the report table. */
  title: string;
  status: FiveReleaseGateStatus;
  /** One line: what was measured against what. */
  summary: string;
  /** Blocking problems (empty on pass). */
  failures: string[];
  /** Non-blocking notes (warnings, ignored advisories, measured numbers). */
  notes: string[];
}

/** The budgets every gate is judged against. All are optional in a budgets file; missing ones use the defaults. */
export interface FiveReleaseBudgets {
  /** Semgrep severities that block (`ERROR` by default). */
  semgrepBlocking: string[];
  /** CodeQL: a result at SARIF level `error`, or with a rule `security-severity` at or above this, blocks. */
  codeqlMinSecuritySeverity: number;
  /** Bundle: the largest single JavaScript file, in bytes. */
  bundleMaxChunkBytes: number;
  /** Bundle: all JavaScript files together, in bytes. */
  bundleMaxTotalJsBytes: number;
  /** Lighthouse: the lowest accepted category score (0-1) per category id. */
  lighthouseMinScores: Record<string, number>;
  /** k6: the highest accepted p(95) of `http_req_duration`, in ms. */
  k6MaxP95Ms: number;
  /** k6: the highest accepted `http_req_failed` rate (0-1). */
  k6MaxErrorRate: number;
}

/** Default budgets (kept generous: the gate is for regressions, the numbers are tightened in the budgets file). */
export const FIVE_RELEASE_BUDGETS: FiveReleaseBudgets = {
  semgrepBlocking: ["ERROR"],
  codeqlMinSecuritySeverity: 7,
  bundleMaxChunkBytes: 3 * 1024 * 1024,
  bundleMaxTotalJsBytes: 12 * 1024 * 1024,
  lighthouseMinScores: { performance: 0.7, accessibility: 0.9, "best-practices": 0.9 },
  k6MaxP95Ms: 500,
  k6MaxErrorRate: 0.01,
};

/** The whole report (the JSON file, and the source of the Markdown one). */
export interface FiveReleaseReport {
  /** The release this audit closes (e.g. `0.6.655`). */
  version: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Strict: a skipped gate fails the run. */
  strict: boolean;
  /** `pass` only when no gate failed (and, in strict mode, none was skipped). */
  overall: "pass" | "fail";
  gates: FiveReleaseGate[];
}

/** The most lines listed per gate (the JSON tool output keeps the rest). */
const MAX_LISTED = 25;

const gate = (id: string, title: string, summary: string, failures: string[], notes: string[] = []): FiveReleaseGate => ({
  id,
  title,
  status: failures.length ? "fail" : "pass",
  summary,
  failures: failures.length > MAX_LISTED ? [...failures.slice(0, MAX_LISTED), `…and ${failures.length - MAX_LISTED} more`] : failures,
  notes,
});

/**
 * A gate whose tool did not produce output.
 *
 * @param id - The gate key.
 * @param title - The gate's name.
 * @param why - What was missing (e.g. the file name).
 * @returns A `skipped` gate.
 */
export function skippedGate(id: string, title: string, why: string): FiveReleaseGate {
  return { id, title, status: "skipped", summary: `not run: ${why}`, failures: [], notes: [] };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Judges Semgrep's `--json` output.
 *
 * @param json - The parsed output (`{ results: [...], errors: [...] }`).
 * @param budgets - The budgets (blocking severities).
 * @returns The `semgrep` gate.
 */
export function judgeSemgrep(json: unknown, budgets: FiveReleaseBudgets = FIVE_RELEASE_BUDGETS): FiveReleaseGate {
  const results = list(obj(json).results);
  const blocking = new Set(budgets.semgrepBlocking.map((s) => s.toUpperCase()));
  const failures: string[] = [];
  let other = 0;
  for (const r of results) {
    const o = obj(r);
    const extra = obj(o.extra);
    const sev = String(extra.severity ?? "").toUpperCase();
    if (blocking.has(sev)) failures.push(`${String(o.path ?? "?")}:${String(obj(o.start).line ?? "?")} ${String(o.check_id ?? "rule")}: ${String(extra.message ?? "").split("\n")[0]}`);
    else other++;
  }
  const errors = list(obj(json).errors).length;
  const notes = [other ? `${other} finding(s) below the blocking severity` : "", errors ? `${errors} Semgrep error(s) while scanning` : ""].filter(Boolean);
  return gate("semgrep", "Semgrep", `${results.length} finding(s), ${failures.length} at ${[...blocking].join("/")}`, failures, notes);
}

/**
 * Judges a CodeQL SARIF file.
 *
 * @param sarif - The parsed SARIF (`{ runs: [{ tool, results }] }`).
 * @param budgets - The budgets (minimum blocking security-severity).
 * @returns The `codeql` gate.
 */
export function judgeCodeql(sarif: unknown, budgets: FiveReleaseBudgets = FIVE_RELEASE_BUDGETS): FiveReleaseGate {
  const failures: string[] = [];
  let total = 0;
  for (const run of list(obj(sarif).runs)) {
    const severity = new Map<string, number>();
    for (const rule of list(obj(obj(obj(run).tool).driver).rules)) {
      const r = obj(rule);
      const s = Number(obj(r.properties)["security-severity"]);
      if (typeof r.id === "string" && Number.isFinite(s)) severity.set(r.id, s);
    }
    for (const res of list(obj(run).results)) {
      total++;
      const r = obj(res);
      const id = String(r.ruleId ?? obj(r.rule).id ?? "rule");
      const sec = severity.get(id);
      if (r.level === "error" || (sec !== undefined && sec >= budgets.codeqlMinSecuritySeverity)) {
        const loc = obj(obj(list(r.locations)[0]).physicalLocation);
        failures.push(`${String(obj(loc.artifactLocation).uri ?? "?")}:${String(obj(loc.region).startLine ?? "?")} ${id}${sec !== undefined ? ` (severity ${sec})` : ""}: ${String(obj(r.message).text ?? "").split("\n")[0]}`);
      }
    }
  }
  return gate("codeql", "CodeQL", `${total} alert(s), ${failures.length} at level error or security-severity ≥ ${budgets.codeqlMinSecuritySeverity}`, failures);
}

/**
 * Judges `pnpm audit --prod --json` with the same rules as the release gate (`docs/audit-ignore.json`).
 *
 * @param audit - The parsed audit output.
 * @param ignoreRaw - The parsed ignore file (or `undefined`).
 * @param today - Today as `YYYY-MM-DD`.
 * @returns The `npm-audit` gate.
 */
export function judgeNpmAudit(audit: unknown, ignoreRaw: unknown, today: string): FiveReleaseGate {
  const ignore = parseAuditIgnore(ignoreRaw);
  const r = checkAudit(audit, ignore.entries, today);
  const failures = [...ignore.findings, ...r.findings].map((f) => f.message);
  if (!obj(audit).advisories) return { ...skippedGate("npm-audit", "Dependency audit", "no advisory data (registry unreachable?)"), notes: r.notes };
  return gate("npm-audit", "Dependency audit", `${Object.keys(obj(obj(audit).advisories)).length} advisory(ies), ${r.findings.length} high/critical not on the ignore list`, failures, r.notes);
}

/** One built file and its size. */
export interface BundleFile {
  /** Path relative to the build folder. */
  path: string;
  bytes: number;
}

/**
 * Judges the web build's JavaScript sizes.
 *
 * @param files - Every file of the build (non-JS files are ignored).
 * @param budgets - The budgets (largest chunk, total).
 * @returns The `bundle` gate.
 */
export function judgeBundle(files: readonly BundleFile[], budgets: FiveReleaseBudgets = FIVE_RELEASE_BUDGETS): FiveReleaseGate {
  const js = files.filter((f) => /\.(m?js)$/.test(f.path)).sort((a, b) => b.bytes - a.bytes);
  const total = js.reduce((s, f) => s + f.bytes, 0);
  const kb = (n: number): string => `${Math.round(n / 1024)} KB`;
  const failures: string[] = [];
  if (total > budgets.bundleMaxTotalJsBytes) failures.push(`total JavaScript ${kb(total)} is over the ${kb(budgets.bundleMaxTotalJsBytes)} budget`);
  for (const f of js) if (f.bytes > budgets.bundleMaxChunkBytes) failures.push(`${f.path} is ${kb(f.bytes)}, over the ${kb(budgets.bundleMaxChunkBytes)} chunk budget`);
  const notes = js.slice(0, 3).map((f) => `largest: ${f.path} ${kb(f.bytes)}`);
  return gate("bundle", "Bundle size", `${js.length} JS file(s), ${kb(total)} total, largest ${js[0] ? kb(js[0].bytes) : "0 KB"}`, failures, notes);
}

/**
 * Judges a Lighthouse result (the LHR JSON of `lighthouse --output=json`).
 *
 * @param lhr - The parsed report (`{ categories: { performance: { score } } }`).
 * @param budgets - The budgets (minimum score per category).
 * @returns The `lighthouse` gate.
 */
export function judgeLighthouse(lhr: unknown, budgets: FiveReleaseBudgets = FIVE_RELEASE_BUDGETS): FiveReleaseGate {
  const cats = obj(obj(lhr).categories);
  const failures: string[] = [];
  const parts: string[] = [];
  for (const [id, min] of Object.entries(budgets.lighthouseMinScores)) {
    const score = obj(cats[id]).score;
    if (typeof score !== "number") {
      failures.push(`category ${id} has no score`);
      continue;
    }
    parts.push(`${id} ${Math.round(score * 100)}`);
    if (score < min) failures.push(`${id} scored ${Math.round(score * 100)}, below ${Math.round(min * 100)}`);
  }
  return gate("lighthouse", "Lighthouse", parts.join(", ") || "no categories", failures);
}

/**
 * Judges a k6 summary: the thresholds written in the k6 script, plus the p95 and error-rate budgets.
 * Reads both formats: `--summary-export` (a threshold is `true` when it failed) and `handleSummary` data
 * (a threshold is `{ ok: boolean }`, the metric numbers sit under `values`).
 *
 * @param summary - The parsed summary.
 * @param budgets - The budgets (p95 ms, error rate).
 * @returns The `k6` gate.
 */
export function judgeK6(summary: unknown, budgets: FiveReleaseBudgets = FIVE_RELEASE_BUDGETS): FiveReleaseGate {
  const metrics = obj(obj(summary).metrics);
  const failures: string[] = [];
  for (const [name, m] of Object.entries(metrics)) {
    for (const [expr, t] of Object.entries(obj(obj(m).thresholds))) {
      const failed = typeof t === "boolean" ? t : obj(t).ok === false;
      if (failed) failures.push(`threshold ${name} ${expr} crossed`);
    }
  }
  const values = (name: string): Record<string, unknown> => {
    const m = obj(metrics[name]);
    return m.values ? obj(m.values) : m;
  };
  const p95 = values("http_req_duration")["p(95)"];
  const failedRate = values("http_req_failed");
  const rate = typeof failedRate.rate === "number" ? failedRate.rate : failedRate.value;
  if (typeof p95 !== "number") failures.push("no http_req_duration p(95) in the summary");
  else if (p95 > budgets.k6MaxP95Ms) failures.push(`p(95) ${Math.round(p95)} ms is over ${budgets.k6MaxP95Ms} ms`);
  if (typeof rate === "number" && rate > budgets.k6MaxErrorRate) failures.push(`error rate ${(rate * 100).toFixed(2)}% is over ${(budgets.k6MaxErrorRate * 100).toFixed(2)}%`);
  const summaryLine = `p(95) ${typeof p95 === "number" ? `${Math.round(p95)} ms` : "?"}, errors ${typeof rate === "number" ? `${(rate * 100).toFixed(2)}%` : "?"}`;
  return gate("k6", "k6 load", summaryLine, failures);
}

/**
 * Reads a budgets file over the defaults; unknown or mistyped keys are ignored.
 *
 * @param raw - The parsed budgets JSON (or `undefined`).
 * @returns The full budgets.
 */
export function parseFiveReleaseBudgets(raw: unknown): FiveReleaseBudgets {
  const o = obj(raw);
  const out: FiveReleaseBudgets = { ...FIVE_RELEASE_BUDGETS, lighthouseMinScores: { ...FIVE_RELEASE_BUDGETS.lighthouseMinScores } };
  const num = (k: keyof FiveReleaseBudgets): void => {
    if (typeof o[k] === "number" && Number.isFinite(o[k])) (out as unknown as Record<string, number>)[k] = o[k] as number;
  };
  num("codeqlMinSecuritySeverity");
  num("bundleMaxChunkBytes");
  num("bundleMaxTotalJsBytes");
  num("k6MaxP95Ms");
  num("k6MaxErrorRate");
  if (Array.isArray(o.semgrepBlocking) && o.semgrepBlocking.every((s) => typeof s === "string")) out.semgrepBlocking = o.semgrepBlocking as string[];
  for (const [k, v] of Object.entries(obj(o.lighthouseMinScores))) if (typeof v === "number" && v >= 0 && v <= 1) out.lighthouseMinScores[k] = v;
  return out;
}

/**
 * Puts the gates together.
 *
 * @param version - The release the audit closes.
 * @param date - `YYYY-MM-DD`.
 * @param gates - Every gate's result.
 * @param strict - A skipped gate fails the run.
 * @returns The report.
 */
export function buildFiveReleaseReport(version: string, date: string, gates: FiveReleaseGate[], strict: boolean): FiveReleaseReport {
  const bad = gates.some((g) => g.status === "fail" || (strict && g.status === "skipped"));
  return { version, date, strict, overall: bad ? "fail" : "pass", gates };
}

const ICON: Record<FiveReleaseGateStatus, string> = { pass: "PASS", fail: "FAIL", skipped: "SKIPPED" };

/**
 * Renders the report as Markdown (a summary table with one row per gate, then the details of each gate).
 *
 * @param report - The report.
 * @returns Markdown text.
 */
export function renderFiveReleaseMarkdown(report: FiveReleaseReport): string {
  const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const lines = [
    `# 5-release audit — ${report.version}`,
    "",
    `Date: ${report.date} · Mode: ${report.strict ? "strict (a skipped gate fails)" : "normal"} · **Overall: ${report.overall.toUpperCase()}**`,
    "",
    "| Gate | Result | Summary |",
    "| --- | --- | --- |",
    ...report.gates.map((g) => `| ${g.title} | ${ICON[g.status]} | ${cell(g.summary)} |`),
  ];
  for (const g of report.gates) {
    if (!g.failures.length && !g.notes.length) continue;
    lines.push("", `## ${g.title} — ${ICON[g.status]}`, "");
    for (const f of g.failures) lines.push(`- ❌ ${f}`);
    for (const n of g.notes) lines.push(`- ${n}`);
  }
  return `${lines.join("\n")}\n`;
}
