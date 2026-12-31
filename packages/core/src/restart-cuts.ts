/**
 * A task whose run KesherAI's own restart keeps cutting off would start again forever (and may be what causes the
 * restart): after a few cuts in a row, with no run that ended in between, it stops and is marked failed.
 */

/** This many cuts in a row end the task. */
export const MAX_RESTART_CUTS = 3;

/** The note of a task that was stopped for it. */
export const RESTART_LOOP_NOTE = "KesherAI restarted during this task 3 times in a row, so it does not start again by itself. Its work is kept on its branch; press Run to try once more.";

/**
 * Counts one more cut.
 *
 * @param t - The task that was running when the app closed; its counter is updated.
 * @returns True when it must not start again by itself (the counter starts over for a later Run by hand).
 */
export function countRestartCut(t: { restartCuts?: number }): boolean {
  t.restartCuts = (t.restartCuts ?? 0) + 1;
  if (t.restartCuts < MAX_RESTART_CUTS) return false;
  delete t.restartCuts;
  return true;
}
