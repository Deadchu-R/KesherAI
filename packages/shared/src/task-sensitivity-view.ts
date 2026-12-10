/**
 * What the task list and the chat card do with a task's stored sensitivity ({@link taskSensitivity}): the three-way
 * filter (all / sensitive / clean), the counts next to it and the short reason text. Pure, so the page, the chat card
 * and the chat tool agree and it is tested on its own. The list's order (WORK_LIST category) is never changed here:
 * filtering keeps the order it is given.
 */
import { categoryRank, type TaskCategory } from "./task-category.js";
import { isTaskSensitivity } from "./task-inbox.js";

/** The filter's values. */
export type SensitivityFilter = "all" | "sensitive" | "clean";

/** The filter's values in the order the chips show them. */
export const SENSITIVITY_FILTERS: readonly SensitivityFilter[] = ["all", "sensitive", "clean"];

/** Whether a value is one of the filter's values. */
export const isSensitivityFilter = (v: unknown): v is SensitivityFilter => v === "all" || v === "sensitive" || v === "clean";

/** The least a task needs to be filtered. */
export interface SensitivityLike { sensitivity?: unknown; category?: TaskCategory | string | undefined }

/**
 * Whether a task is sensitive. A task without a stored label (an older PC) counts as clean here; the PC labels it on its next load.
 *
 * @param t - The task.
 */
export const isSensitiveTask = (t: SensitivityLike): boolean => isTaskSensitivity(t.sensitivity) && t.sensitivity.level === "sensitive";

/**
 * Keeps the tasks of one filter value, in their own order.
 *
 * @param tasks - The tasks.
 * @param f - The filter.
 */
export function filterBySensitivity<T extends SensitivityLike>(tasks: readonly T[], f: SensitivityFilter): T[] {
  return f === "all" ? [...tasks] : tasks.filter((t) => isSensitiveTask(t) === (f === "sensitive"));
}

/**
 * The numbers beside the filter chips.
 *
 * @param tasks - The tasks.
 */
export function sensitivityCounts(tasks: readonly SensitivityLike[]): Record<SensitivityFilter, number> {
  const sensitive = tasks.filter(isSensitiveTask).length;
  return { all: tasks.length, sensitive, clean: tasks.length - sensitive };
}

/**
 * The reasons as one short line (the chip's tooltip), words only: `high-risk, path: auth/**, token`.
 *
 * @param t - The task.
 */
export function sensitivityReasonText(t: SensitivityLike): string {
  return isTaskSensitivity(t.sensitivity) ? t.sensitivity.reasons.map((r) => r.replace(/^word: /, "")).join(", ") : "";
}

/**
 * Tasks in the WORK_LIST category order (most important first), ties keeping their own order: the order the list and
 * the chat card show, whatever the filter.
 *
 * @param tasks - The tasks.
 */
export function byCategoryOrder<T extends SensitivityLike>(tasks: readonly T[]): T[] {
  return tasks.map((t, i) => ({ t, i })).sort((a, b) => categoryRank(a.t.category as TaskCategory | undefined) - categoryRank(b.t.category as TaskCategory | undefined) || a.i - b.i).map((x) => x.t);
}
