/**
 * A predictive token budget for a task and a runaway interceptor (research CH-5): the budget comes from the step
 * estimate ({@link estimateTaskSteps}) times a per-kind cost of a step; when the run has spent {@link NUDGE_RATIO}
 * times the budget and no edit was accepted, it gets one reflection nudge. No model call, pure functions.
 */
import { estimateTaskSteps, type StepEstimateInput } from "./task-steps.js";

/** Rough tokens one step costs (prompt + answer), by task kind. */
export const TOKENS_PER_STEP = { research: 6000, code: 9000 } as const;
/** The nudge comes at this many times the budget. */
export const NUDGE_RATIO = 2.5;

/**
 * The token budget of a task.
 *
 * @param t - The task's own fields.
 * @returns Tokens the task is expected to use.
 */
export function estimateTokenBudget(t: StepEstimateInput): number {
  return estimateTaskSteps(t) * (t.kind === "research" ? TOKENS_PER_STEP.research : TOKENS_PER_STEP.code);
}

/** The state the interceptor keeps for one run. */
export interface RunawayState {
  budget: number;
  used: number;
  /** An edit was accepted (a write or edit tool succeeded). */
  edited: boolean;
  /** The nudge was already given: it is given once. */
  nudged: boolean;
}

/**
 * Starts the interceptor for a run.
 *
 * @param budget - The token budget ({@link estimateTokenBudget}).
 * @returns A fresh state.
 */
export function startRunaway(budget: number): RunawayState {
  return { budget, used: 0, edited: false, nudged: false };
}

/**
 * Records one step and says whether the run should now get the reflection nudge. Mutates the state.
 *
 * @param s - The run's state.
 * @param tokens - Tokens this step used.
 * @param edited - This step was an accepted edit.
 * @param he - Hebrew (else English) text.
 * @returns The nudge text, once, when the run spent {@link NUDGE_RATIO}x the budget with no accepted edit; else undefined.
 */
export function noteRunawayStep(s: RunawayState, tokens: number, edited: boolean, he: boolean): string | undefined {
  s.used += Math.max(0, tokens);
  if (edited) s.edited = true;
  if (s.nudged || s.edited || s.used < s.budget * NUDGE_RATIO) return undefined;
  s.nudged = true;
  return he
    ? "עברת פי 2.5 מהתקציב ועדיין אין עריכה שהתקבלה. עצור רגע: מה המטרה, מה כבר ידוע, ומה העריכה הקטנה הבאה? בצע אותה עכשיו."
    : "You have used 2.5x the budget and no edit has been accepted. Pause: what is the goal, what do you already know, and what is the smallest next edit? Make it now.";
}
