import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLE_REPORT_LIMITS, formatRoleReport, parseRoleReport, roleReportOrText, safeFileRef } from "./role-report.js";

test("parses a fenced report with prose around it and both key styles", () => {
  const r = parseRoleReport('Here you go:\n```json\n{"findings":["a bug in x"],"file_refs":["src/x.ts:12"],"confidence":0.8,"open_questions":["why?"]}\n```\nDone.');
  assert.deepEqual(r, { findings: ["a bug in x"], fileRefs: ["src/x.ts:12"], confidence: 0.8, openQuestions: ["why?"] });
  assert.deepEqual(parseRoleReport('{"findings":["f"],"fileRefs":["a.ts"],"openQuestions":["q"]}')?.fileRefs, ["a.ts"]);
});

test("braces inside strings and an earlier non-JSON brace do not break it", () => {
  const r = parseRoleReport('use {curly} then {"findings":["a } b"],"confidence":1}');
  assert.deepEqual(r?.findings, ["a } b"]);
});

test("no object or no findings gives undefined", () => {
  assert.equal(parseRoleReport("plain text"), undefined);
  assert.equal(parseRoleReport('{"findings":[],"confidence":1}'), undefined);
  assert.equal(parseRoleReport("[1,2]"), undefined);
});

test("confidence is clamped, a percentage is scaled, a missing one is 0.5", () => {
  assert.equal(parseRoleReport('{"findings":["f"],"confidence":85}')?.confidence, 0.85);
  assert.equal(parseRoleReport('{"findings":["f"],"confidence":-3}')?.confidence, 0);
  assert.equal(parseRoleReport('{"findings":["f"],"confidence":"0.4"}')?.confidence, 0.4);
  assert.equal(parseRoleReport('{"findings":["f"]}')?.confidence, 0.5);
});

test("unsafe file references are dropped, counts and lengths are capped", () => {
  for (const bad of ["/etc/passwd", "C:\\Users\\x", "~/.ssh/id_rsa", "../a.ts", "a/../../b", "a\nb", ""]) assert.equal(safeFileRef(bad), false, bad);
  assert.equal(safeFileRef("src/a.ts:3"), true);
  const many = Array.from({ length: 40 }, (_, i) => `f${i}.ts`);
  const r = parseRoleReport(JSON.stringify({ findings: Array.from({ length: 30 }, () => "x".repeat(900)), file_refs: ["/abs", ...many], confidence: 1 }))!;
  assert.equal(r.findings.length, ROLE_REPORT_LIMITS.findings);
  assert.equal(r.findings[0]!.length, ROLE_REPORT_LIMITS.findingChars);
  assert.equal(r.fileRefs.length, ROLE_REPORT_LIMITS.fileRefs);
  assert.ok(!r.fileRefs.includes("/abs"));
});

test("roleReportOrText keeps a hop that ignored the format, and formatRoleReport is short", () => {
  assert.deepEqual(roleReportOrText("just prose"), { findings: ["just prose"], fileRefs: [], confidence: 0.3, openQuestions: [] });
  assert.equal(roleReportOrText("  ").confidence, 0);
  assert.equal(formatRoleReport({ findings: ["a"], fileRefs: ["x.ts"], confidence: 0.9, openQuestions: ["q"] }), "- a\nFiles: x.ts\nConfidence: 0.9\nOpen:\n- q");
});
