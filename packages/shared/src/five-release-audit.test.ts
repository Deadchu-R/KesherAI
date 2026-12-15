import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFiveReleaseReport, judgeBundle, judgeCodeql, judgeK6, judgeLighthouse, judgeNpmAudit, judgeSemgrep, parseFiveReleaseBudgets, renderFiveReleaseMarkdown, skippedGate } from "./five-release-audit.js";

test("semgrep: only ERROR blocks, warnings are notes", () => {
  const g = judgeSemgrep({ results: [
    { check_id: "a", path: "x.ts", start: { line: 3 }, extra: { severity: "ERROR", message: "bad\nmore" } },
    { check_id: "b", path: "y.ts", start: { line: 1 }, extra: { severity: "WARNING", message: "meh" } },
  ], errors: [] });
  assert.equal(g.status, "fail");
  assert.deepEqual(g.failures, ["x.ts:3 a: bad"]);
  assert.match(g.notes[0], /1 finding/);
  assert.equal(judgeSemgrep({ results: [] }).status, "pass");
});

test("codeql: level error or security-severity >= 7 blocks", () => {
  const sarif = { runs: [{
    tool: { driver: { rules: [{ id: "js/xss", properties: { "security-severity": "7.8" } }, { id: "js/low", properties: { "security-severity": "3.1" } }] } },
    results: [
      { ruleId: "js/xss", level: "warning", message: { text: "xss" }, locations: [{ physicalLocation: { artifactLocation: { uri: "a.ts" }, region: { startLine: 9 } } }] },
      { ruleId: "js/low", level: "note", message: { text: "low" } },
    ],
  }] };
  const g = judgeCodeql(sarif);
  assert.equal(g.status, "fail");
  assert.equal(g.failures.length, 1);
  assert.match(g.failures[0], /^a\.ts:9 js\/xss \(severity 7\.8\)/);
});

test("npm audit: high blocks, no data is skipped", () => {
  const g = judgeNpmAudit({ advisories: { "1": { id: 1, github_advisory_id: "GHSA-x", severity: "high", module_name: "foo" } } }, undefined, "2026-12-15");
  assert.equal(g.status, "fail");
  assert.equal(judgeNpmAudit({ error: { code: "ENOTFOUND" } }, undefined, "2026-12-15").status, "skipped");
  assert.equal(judgeNpmAudit({ advisories: {} }, undefined, "2026-12-15").status, "pass");
});

test("bundle: chunk and total budgets", () => {
  const b = parseFiveReleaseBudgets({ bundleMaxChunkBytes: 100, bundleMaxTotalJsBytes: 150 });
  const g = judgeBundle([{ path: "a.js", bytes: 120 }, { path: "b.js", bytes: 50 }, { path: "c.css", bytes: 999 }], b);
  assert.equal(g.status, "fail");
  assert.equal(g.failures.length, 2);
  assert.equal(judgeBundle([{ path: "a.js", bytes: 10 }], b).status, "pass");
});

test("lighthouse: score below the minimum fails, a missing category fails", () => {
  const ok = { categories: { performance: { score: 0.9 }, accessibility: { score: 0.95 }, "best-practices": { score: 1 } } };
  assert.equal(judgeLighthouse(ok).status, "pass");
  const g = judgeLighthouse({ categories: { performance: { score: 0.5 }, accessibility: { score: 0.95 } } });
  assert.deepEqual(g.failures, ["performance scored 50, below 70", "category best-practices has no score"]);
});

test("k6: summary-export and handleSummary formats", () => {
  const exported = { metrics: { http_req_duration: { "p(95)": 320, thresholds: { "p(95)<500": false } }, http_req_failed: { value: 0, thresholds: { "rate<0.01": false } } } };
  assert.equal(judgeK6(exported).status, "pass");
  const handled = { metrics: { http_req_duration: { values: { "p(95)": 900 }, thresholds: { "p(95)<500": { ok: false } } }, http_req_failed: { values: { rate: 0.05 } } } };
  const g = judgeK6(handled);
  assert.equal(g.status, "fail");
  assert.equal(g.failures.length, 3);
  assert.equal(judgeK6({}).status, "fail");
});

test("report: strict turns a skipped gate into an overall fail; markdown has the table", () => {
  const gates = [judgeSemgrep({ results: [] }), skippedGate("k6", "k6 load", "k6-summary.json missing")];
  assert.equal(buildFiveReleaseReport("0.6.1", "2026-12-15", gates, false).overall, "pass");
  const strict = buildFiveReleaseReport("0.6.1", "2026-12-15", gates, true);
  assert.equal(strict.overall, "fail");
  const md = renderFiveReleaseMarkdown(strict);
  assert.match(md, /\| Semgrep \| PASS \|/);
  assert.match(md, /\| k6 load \| SKIPPED \| not run: k6-summary\.json missing \|/);
  assert.match(md, /Overall: FAIL/);
});
