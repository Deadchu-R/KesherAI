/**
 * Where a task's status pill leads when tapped (phone and computer): the run's own view when the task has
 * a run, otherwise the task page. Pure, so the rule is tested without the page.
 */

/**
 * The hash route a status pill opens.
 * @param taskId the inbox task id (e.g. `r-20261126-06`)
 * @param runId the id of the task's run, when it has one
 */
export function statusPillHref(taskId: string, runId?: string | null): string {
  return runId ? `#/runs/${encodeURIComponent(runId)}` : `#/task-inbox/${encodeURIComponent(taskId)}`;
}
