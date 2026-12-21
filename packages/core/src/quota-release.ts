/**
 * Stale quota stops: a task parked as `deferred-quota` (the board's "waiting-run" with the attention reason "quota")
 * whose reset time has passed, on a provider that has quota now, goes back to `waiting`. It then takes its place in the
 * executor's line by category ({@link lineOrder}), not by the time it was parked. Pure (no I/O): the runner passes its tasks.
 *
 * @packageDocumentation
 */
import { classifyCategory, isTaskCategory, type InboxTaskView } from "@kesher/shared";

/**
 * Releases the quota stops that are over and gives every task without a category one (a category already set, by the
 * file or by hand, is never changed).
 *
 * @param tasks - The inbox's tasks (changed in place).
 * @param now - The clock (ms).
 * @param hasQuota - Whether the task's provider has quota now (the caller's own check).
 * @returns The ids of the tasks changed.
 */
export function releaseStaleQuota(tasks: InboxTaskView[], now: number, hasQuota: (t: InboxTaskView) => boolean): string[] {
  const changed: string[] = [];
  for (const t of tasks) {
    let touched = false;
    if (!isTaskCategory(t.category)) {
      t.category = classifyCategory(t);
      touched = true;
    }
    if (t.status === "deferred-quota" && (t.retryAt ?? 0) <= now && hasQuota(t)) {
      t.status = "waiting";
      delete t.retryAt;
      delete t.quotaAskAt;
      touched = true;
    }
    if (touched) changed.push(t.id);
  }
  return changed;
}
