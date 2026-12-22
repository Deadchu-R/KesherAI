import { TASK_CATEGORIES, type TaskCategory } from "@kesher/shared";

/**
 * The task inbox's category chips. The row folds all but the first few into "+N", so the categories that have tasks
 * come first; within each group the work list's category order stays.
 *
 * @param counts - How many tasks each category has (a missing one has none).
 * @returns Every category with its count, the ones with tasks first.
 */
export function categoryChips(counts: Partial<Record<TaskCategory, number>> | undefined): { id: TaskCategory; count: number }[] {
  const all = TASK_CATEGORIES.map((id) => ({ id, count: counts?.[id] ?? 0 }));
  return [...all.filter((c) => c.count > 0), ...all.filter((c) => c.count === 0)];
}
