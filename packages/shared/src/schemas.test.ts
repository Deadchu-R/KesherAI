import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCriticFeedback,
  parsePlannerPlan,
  parseWorkerReport,
  contractSize,
  PlannerTaskInputSchema,
  WorkerTaskSchema,
  ROLE_CONTRACT_LIMITS,
  type WorkerReport,
} from "./schemas.js";

const report: WorkerReport = {
  taskId: "q1",
  summary: "The bug is in parser.ts: readLine does not handle an empty line.",
  findings: ["readLine throws on empty input", "no test covers it"],
  fileRefs: ["packages/agent/src/parser.ts"],
  confidence: 0.8,
  openQuestions: [],
};

test("planner: valid plan parses, fenced and snake_case too", () => {
  const ok = parsePlannerPlan('```json\n{"subtasks":[{"id":"q1","question":"What does X do?"}],"focus":"X"}\n```');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.subtasks[0]!.id, "q1");
    assert.equal(ok.value.focus, "X");
  }
  const snake = parsePlannerPlan('{"sub_tasks": [{"id": "q1", "question": "q"}]}');
  assert.equal(snake.ok, true); // snake_case keys are normalized
  if (snake.ok) assert.equal(snake.value.subtasks[0]!.id, "q1");
});

test("planner: prose around the JSON still parses; violation fails validation", () => {
  const ok = parsePlannerPlan(`Here is the plan:\n{"subtasks": [{"id": "q1", "question": "q"}]}\nDone.`);
  assert.equal(ok.ok, true);
  const bad = parsePlannerPlan('{"subtasks": []}');
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /subtasks/);
  const noJson = parsePlannerPlan("I would just answer directly.");
  assert.equal(noJson.ok, false);
});

test("worker: report parses, and unsafe file refs fail validation", () => {
  const ok = parseWorkerReport(JSON.stringify(report));
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.value.confidence, 0.8);
  const evil = parseWorkerReport(JSON.stringify({ ...report, fileRefs: ["../../etc/passwd", "C:\\Windows\\system32"] }));
  assert.equal(evil.ok, false);
  if (!evil.ok) assert.match(evil.error, /fileRefs/);
  const clamped = parseWorkerReport(JSON.stringify({ ...report, confidence: 5 }));
  assert.equal(clamped.ok, false); // confidence outside 0-1 violates the contract
});

test("critic: ok and fixes both parse; too many issues fail", () => {
  const ok = parseCriticFeedback('{"ok": true}');
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value.issues, []);
  const fixes = parseCriticFeedback('{"ok": false, "issues": [{"severity": "high", "text": "wrong file"}]}');
  assert.equal(fixes.ok, true);
  if (fixes.ok) assert.equal(fixes.value.issues[0]!.severity, "high");
  const tooMany = parseCriticFeedback(
    JSON.stringify({ ok: false, issues: Array.from({ length: ROLE_CONTRACT_LIMITS.maxIssues + 1 }, () => ({ severity: "low", text: "x" })) }),
  );
  assert.equal(tooMany.ok, false);
});

test("task inputs validate and cap sizes", () => {
  assert.equal(PlannerTaskInputSchema.safeParse({ request: "hi", context: "c" }).success, true);
  assert.equal(PlannerTaskInputSchema.safeParse({ request: "" }).success, false);
  assert.equal(PlannerTaskInputSchema.safeParse({ request: "x".repeat(ROLE_CONTRACT_LIMITS.requestChars + 1) }).success, false);
  assert.equal(WorkerTaskSchema.safeParse({ id: "q1", question: "q", request: "r" }).success, true);
  assert.equal(WorkerTaskSchema.safeParse({ id: "q1", question: "q" }).success, false);
});

test("size: a validated report is at least 60% smaller than raw prose forwarding", () => {
  const prose = [
    "So, I looked at the request and I think the thing you should know is that the parser in packages/agent/src/parser.ts",
    "does not handle the empty line case at all, and when that happens it throws, which means the whole read fails, and I also",
    "noticed there is no test for it, so nobody would catch a regression, and while reading I also found that the caller in",
    "session.ts catches the error but only logs it, so the user never sees anything, which is why it looked like it worked,",
    "and I went on to check three more files and the same pattern appears in two of them, and honestly the cleanest fix is to",
    "check for the empty string before splitting, then add a test, and also maybe surface the error to the user instead of only",
    "logging it, which would make the whole thing much easier to debug next time something like this happens again.",
  ].join(" ");
  const size = contractSize(report);
  assert.ok(size < prose.length * 0.4, `report ${size} chars should be under 40% of prose ${prose.length} chars`);
});
