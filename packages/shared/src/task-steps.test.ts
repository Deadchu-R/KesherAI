import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateTaskSteps, estimateTaskTokenBudget, TOKENS_PER_STEP, runawayNudge, RUNAWAY_FACTOR, researchParts } from "./task-steps.js";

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
  test("the token budget is the step estimate times the tokens of one step", () => {
  const est = estimateTaskSteps(base);
  assert.equal(estimateTaskTokenBudget(base), est * TOKENS_PER_STEP);
  assert.equal(estimateTaskTokenBudget({ ...base, kind: "research" }), estimateTaskSteps({ ...base, kind: "research" }) * TOKENS_PER_STEP);
});

const est = estimateTaskSteps(base);
test("the runaway nudge fires once, at 2.5x the estimate with no accepted edit", () => {
  // Not yet a runaway: under the factor, or an edit was accepted, or it already fired.
  assert.equal(runawayNudge({ steps: est * 2, estSteps: est, acceptedEdits: 0 }, true), undefined);
  assert.equal(runawayNudge({ steps: est * 3, estSteps: est, acceptedEdits: 1 }, true), undefined);
  assert.equal(runawayNudge({ steps: est * 3, estSteps: est, acceptedEdits: 0, nudged: true }, true), undefined);
  // At 2.5x with no accepted edit: one nudge, Hebrew and English.
  const he = runawayNudge({ steps: est * 2.5, estSteps: est, acceptedEdits: 0 }, true);
  const en = runawayNudge({ steps: est * 2.5, estSteps: est, acceptedEdits: 0 }, false);
  assert.match(he!, /^\[KesherAI\] /);
  assert.match(en!, /^\[KesherAI\] /);
  assert.notEqual(he, en);
  // A zero estimate never nudges.
  assert.equal(runawayNudge({ steps: 100, estSteps: 0, acceptedEdits: 0 }, false), undefined);
});

const light = { runBy: "antigravity", maxFiles: 4, goal: "x".repeat(100) } as unknown as Parameters<typeof estimateTaskSteps>[0];
  assert.equal(estimateTaskSteps(light), estimateTaskSteps({ ...base }));
});

test("a summary-list task without its check is estimated like an empty check (no crash)", () => {
  const { check: _drop, ...noCheck } = base;
  assert.equal(estimateTaskSteps(noCheck), estimateTaskSteps(base));
});
