import { dirname } from "node:path";

import type { PlanStep } from "@kesher/shared";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedFile } from "./owned-file.js";

/** Plans and checking the model's steps live in @kesher/shared (study-plan.ts), shared with the phone. */
export { checkPlan, planPrompt, type PlanStep } from "@kesher/shared";
/** A plan for one assignment. */
export interface StudyPlan { id: string; title: string; course: string; due: number; steps: PlanStep[]; createdAt: number; calendar?: boolean }

/** Plans kept in one file in the Study folder. */
export class StudyPlans {
  private readonly owned: OwnedFile;

  /**
   * @param file - The plans file.
   * @param kesherd - Whether and where kesherd runs: it then owns the file (docs/KESHERD.md, "D2").
   */
  constructor(file: string, kesherd?: () => KesherdPortOptions | undefined) {
    this.owned = new OwnedFile(file, "study-plans", kesherd, dirname(dirname(file)));
  }

  private read(text: string | undefined): StudyPlan[] {
    let raw: unknown;
    try {
      raw = JSON.parse(text!);
    } catch {
      // No file, or a damaged one.
    }
    return Array.isArray(raw) ? (raw as StudyPlan[]) : [];
  }

  /** Every plan, soonest due first. */
  async list(): Promise<StudyPlan[]> {
    return this.read(await this.owned.read()).sort((a, b) => a.due - b.due);
  }

  /** One change to the plans as they are now. */
  private change(edit: (plans: StudyPlan[]) => StudyPlan[]): Promise<void> {
    return this.owned.update((text) => ({ text: JSON.stringify(edit(this.read(text).sort((a, b) => a.due - b.due))), result: undefined }));
  }

  /** Minutes already planned per day (open steps of other plans). */
  async busy(except?: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const p of await this.list()) if (p.id !== except) for (const s of p.steps) if (!s.done) out[s.date] = (out[s.date] ?? 0) + s.minutes;
    return out;
  }

  /** Adds or replaces a plan. */
  async put(plan: StudyPlan): Promise<StudyPlan> {
    // Plans long past their due day leave after two weeks.
    await this.change((all) => [...all.filter((p) => p.id !== plan.id && p.due > Date.now() - 14 * 86_400_000), plan]);
    return plan;
  }

  /** One plan. */
  async get(id: string): Promise<StudyPlan | undefined> {
    return (await this.list()).find((p) => p.id === id);
  }

  /** Removes a plan. */
  async remove(id: string): Promise<void> {
    await this.change((all) => all.filter((p) => p.id !== id));
  }
}
