import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetKindOf, budgetNudgeDue, budgetNudgeText, estimateTaskSteps, researchParts, taskTokenBudget, TASK_BUDGET_NUDGE_FACTOR, TASK_TOKEN_BUDGET } from "./task-steps.js";

const base = { runBy: "antigravity", maxFiles: 4, goal: "x".repeat(100), check: "" } as const;

test("research parts are the acceptance list items, at least one", () => {
  assert.equal(researchParts(undefined), 1);
  assert.equal(researchParts("no list here"), 1);
  assert.equal(researchParts("- a\n* b\n1. c\n2) d\ntext"), 4);
});

test("a free-Gemini research task: parts (at most 3) x (search + read) + write", () => {
  assert.equal(estimateTaskSteps({ ...base, runBy: "gemini", kind: "research", acceptance: "- a\n- b" }), 5);
  assert.equal(estimateTaskSteps({ ...base, runBy: "gemini", kind: "research", acceptance: "- a\n- b\n- c\n- d\n- e" }), 7);
  assert.equal(estimateTaskSteps({ ...base, runBy: "gemini", kind: "research" }), 3);
});

test("a big research task counts more parts, up to 8", () => {
  assert.equal(estimateTaskSteps({ ...base, kind: "research", acceptance: "- a\n- b\n- c\n- d\n- e" }), 11);
  assert.equal(estimateTaskSteps({ ...base, kind: "research", acceptance: Array.from({ length: 20 }, (_, i) => `- p${i}`).join("\n") }), 17);
});

test("a code task: files, goal length and a check", () => {
  assert.equal(estimateTaskSteps(base), 3 + 4 + 1);
  assert.equal(estimateTaskSteps({ ...base, check: "pnpm -s typecheck" }), 10);
  assert.equal(estimateTaskSteps({ ...base, goal: "x".repeat(1000) }), 3 + 4 + 3);
  assert.equal(estimateTaskSteps({ ...base, maxFiles: 60 }), 3 + 15 + 1);
  assert.equal(estimateTaskSteps({ ...base, runBy: "local", maxFiles: 0, goal: "" }), 4);
});

test("a step in plain words, with the user folder hidden", async () => {
  const { stepNote, describeStep } = await import("./task-steps.js");
  const read = stepNote("read_file", { path: "C:\\Users\\dana\\x\\worktrees\\r1\\apps\\web\\src\\Chat.tsx" }, 1);
  assert.equal(read.target, "apps\\web\\src\\Chat.tsx");
  assert.equal(describeStep(read, false), "Reading apps\\web\\src\\Chat.tsx");
  assert.equal(describeStep(stepNote("bash", { command: "pnpm vitest run" }, 1), true), "מריץ בדיקות");
  assert.equal(describeStep(stepNote("grep", { pattern: "stepLine" }, 1), false), "Searching for stepLine");
  assert.equal(describeStep(stepNote("edit", { file_path: "/home/dana/app/a.ts" }, 1, true), false), "Editing ~/app/a.ts (failed)");
});

test("a summary task (no check field, as /api/task-inbox?fields=summary sends it) does not throw", () => {
  const light = { runBy: "antigravity", maxFiles: 4, goal: "x".repeat(100) } as unknown as Parameters<typeof estimateTaskSteps>[0];
  assert.equal(estimateTaskSteps(light), estimateTaskSteps({ ...base }));
});

test("a summary-list task without its check is estimated like an empty check (no crash)", () => {
  const { check: _drop, ...noCheck } = base;
  assert.equal(estimateTaskSteps(noCheck), estimateTaskSteps(base));
});

test("the kind comes from the task's words: bugfix, feature, research, docs, other", () => {
  assert.equal(budgetKindOf("Fix the crash on startup"), "bugfix");
  assert.equal(budgetKindOf("תיקון באג במסך הצ'אט"), "bugfix");
  assert.equal(budgetKindOf("Add a new screen for designs"), "feature");
  assert.equal(budgetKindOf("Research the options for token budgeting"), "research");
  assert.equal(budgetKindOf("מחקר: איפה שומרים את התקציב"), "research");
  assert.equal(budgetKindOf("Update the README and the changelog"), "docs");
  assert.equal(budgetKindOf("something with no keyword"), "other");
  // Docs first: "add a research report to the docs" is a docs task by its own words? No: research wins over docs is not wanted; docs is checked first.
  assert.equal(budgetKindOf("docs: fix the readme"), "docs");
});

test("the budget of a kind, grown by the step estimate but never below half or above double", () => {
  assert.equal(taskTokenBudget({ kind: "bugfix" }), TASK_TOKEN_BUDGET.bugfix);
  assert.equal(taskTokenBudget({ kind: "feature" }), TASK_TOKEN_BUDGET.feature);
  assert.equal(taskTokenBudget({ kind: "unknown-kind" }), TASK_TOKEN_BUDGET.other);
  // 12 steps is the budget's own size.
  assert.equal(taskTokenBudget({ kind: "bugfix", steps: 12 }), 15_000);
  assert.equal(taskTokenBudget({ kind: "bugfix", steps: 6 }), 7_500);
  assert.equal(taskTokenBudget({ kind: "bugfix", steps: 2 }), 7_500);
  assert.equal(taskTokenBudget({ kind: "bugfix", steps: 60 }), 30_000);
  assert.equal(taskTokenBudget(), TASK_TOKEN_BUDGET.other);
});

test("a simulated loop: the nudge is due once, at 2.5x, only with no accepted edit", () => {
  const budget = taskTokenBudget({ kind: "bugfix", steps: 4 });
  let used = 0;
  let nudged = false;
  let nudges = 0;
  let acceptedEdit = false;
  // A runaway loop that only reads and edits files that never get accepted.
  for (let turn = 0; turn < 40; turn++) {
    used += 1000;
    if (budgetNudgeDue(used, budget, acceptedEdit, nudged)) {
      nudged = true;
      nudges++;
      assert.match(budgetNudgeText(false, used, budget), /Token budget exceeded/);
      assert.match(budgetNudgeText(true, used, budget), /חריגה מתקציב הטוקנים/);
    }
  }
  assert.equal(nudges, 1, "one nudge only");
  assert.equal(used, 40_000);
  assert.ok(used > budget * TASK_BUDGET_NUDGE_FACTOR);
  // With an accepted edit along the way, no nudge at all.
  let nudges2 = 0;
  let used2 = 0;
  for (let turn = 0; turn < 40; turn++) {
    used2 += 1000;
    if (turn === 3) acceptedEdit = true;
    if (budgetNudgeDue(used2, budget, acceptedEdit, nudged)) nudges2++;
  }
  assert.equal(nudges2, 0);
  // A healthy loop that never passes the budget: no nudge.
  assert.equal(budgetNudgeDue(budget, budget, false, false), false);
});
