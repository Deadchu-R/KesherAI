import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokenBudget, noteRunawayStep, startRunaway, TOKENS_PER_STEP } from "./token-budget.js";
import { estimateTaskSteps, type StepEstimateInput } from "./task-steps.js";

const code: StepEstimateInput = { runBy: "local", maxFiles: 2, goal: "fix it" };

test("budget is steps times the per-kind cost", () => {
  assert.equal(estimateTokenBudget(code), estimateTaskSteps(code) * TOKENS_PER_STEP.code);
  const r: StepEstimateInput = { ...code, kind: "research", acceptance: "- a\n- b" };
  assert.equal(estimateTokenBudget(r), estimateTaskSteps(r) * TOKENS_PER_STEP.research);
});

test("simulated loop: reading only gets one nudge at 2.5x", () => {
  const s = startRunaway(10000);
  const nudges: number[] = [];
  for (let i = 0; i < 20; i++) if (noteRunawayStep(s, 2000, false, false)) nudges.push(i);
  assert.deepEqual(nudges, [12]); // 13 x 2000 = 26000 >= 25000, once
});

test("no nudge after an accepted edit, Hebrew text on request", () => {
  const s = startRunaway(1000);
  assert.equal(noteRunawayStep(s, 100, true, false), undefined);
  assert.equal(noteRunawayStep(s, 9000, false, false), undefined);
  const h = startRunaway(1000);
  assert.match(noteRunawayStep(h, 3000, false, true) ?? "", /תקציב/);
});
