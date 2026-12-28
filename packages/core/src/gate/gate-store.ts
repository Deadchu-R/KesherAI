/**
 * Keeps the gate's plan steps that are scheduled for later (gate-scheduled.json, next to the chat timers' timers.json),
 * so they are still there, and still run, after KesherAI restarts. Same style as chat-timers.ts: one small JSON file,
 * read once at start, rewritten in order after each change.
 */
import { readFileSync } from "node:fs";

import type { GateStepResult } from "@kesher/shared";
import { MODEL_KINDS } from "./manifest.js";
import { MAX_STEPS, planOrder, type GatePlan } from "./plan.js";
import type { PlanSnapshot, StepState } from "./plan-runner.js";
import { writeFileSafe } from "../replace-file.js";

/** One plan with a step waiting for its time. */
export interface StoredPlan {
  planId: string;
  chatId: string;
  plan: GatePlan;
  snapshot: PlanSnapshot;
}

/** The most plans kept (a plan is a few steps; this is far more than anyone schedules). */
export const STORED_PLANS_MAX = 50;

const STATES = new Set<StepState>(["pending", "running", "done", "failed", "skipped"]);

/**
 * Checks one entry read from the file; anything that is not the exact shape is dropped, so a damaged or edited file
 * cannot make the gate run something odd.
 *
 * @param x - A parsed JSON value.
 * @returns The entry, or undefined.
 */
export function checkStored(x: unknown): StoredPlan | undefined {
  const o = x as Partial<StoredPlan> | null;
  if (!o || typeof o.planId !== "string" || typeof o.chatId !== "string" || !o.plan || !Array.isArray(o.plan.steps) || !o.snapshot) return undefined;
  const s = o.snapshot;
  if (typeof s.stepId !== "string" || (s.at === undefined && !s.afterFree) || (s.at !== undefined && typeof s.at !== "number")) return undefined;
  const steps = o.plan.steps;
  const stepOk = (t: unknown): boolean => {
    const p = t as Record<string, unknown> | null;
    return !!p && typeof p.id === "string" && (MODEL_KINDS as readonly unknown[]).includes(p.kind) && typeof p.model === "string" && typeof p.input === "string" && Array.isArray(p.dependsOn) && p.dependsOn.every((d) => typeof d === "string") && typeof p.estSec === "number";
  };
  if (!steps.length || steps.length > MAX_STEPS || !steps.every(stepOk) || !steps.some((t) => t.id === s.stepId)) return undefined;
  // One id each, known dependencies and no circle, as for a new plan.
  if (new Set(steps.map((t) => t.id)).size !== steps.length || !planOrder(steps)) return undefined;
  if (!s.states || typeof s.states !== "object" || !Object.values(s.states).every((v) => STATES.has(v))) return undefined;
  return { planId: o.planId, chatId: o.chatId, plan: o.plan, snapshot: { states: s.states, results: (s.results ?? {}) as Record<string, GateStepResult>, stepId: s.stepId, ...(s.at !== undefined ? { at: s.at } : {}), ...(s.afterFree ? { afterFree: true } : {}) } };
}

/** The file of scheduled plan steps. */
export class GateStore {
  private saving = Promise.resolve();

  /** @param file - gate-scheduled.json. */
  constructor(private readonly file: string) {}

  /** @returns The saved plans (none when the file is missing or damaged). */
  load(): StoredPlan[] {
    try {
      const a = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      return Array.isArray(a) ? a.map(checkStored).filter((x): x is StoredPlan => !!x).slice(0, STORED_PLANS_MAX) : [];
    } catch {
      return [];
    }
  }

  /**
   * Replaces the file's content (writes run one after another).
   *
   * @param items - Every plan with a scheduled step now.
   */
  save(items: readonly StoredPlan[]): void {
    const data = JSON.stringify(items.slice(0, STORED_PLANS_MAX), null, 1);
    this.saving = this.saving.then(() => writeFileSafe(this.file, data)).catch(() => undefined);
  }
}
