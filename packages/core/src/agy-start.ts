/**
 * How often Antigravity (agy) runs may start (2026-12-06: the phone in remote barely answered while the PC was loaded;
 * main.log showed 8 agy starts in 15 minutes, each with its own worktree add and remove, mostly short failed runs
 * started again a moment later).
 *
 * The task inbox already runs one Antigravity task at a time (its single run slot). This adds a short wait after a run
 * that failed quickly, so a failing task is not started again at once from the phone, the hub or the connector; a
 * press of Run on the PC itself still starts it at once.
 */

/** A run shorter than this that did not finish well counts as a quick failure (ms). */
export const AGY_SHORT_RUN_MS = 3 * 60_000;

/** The default wait after a quick failure before the next Antigravity start (seconds; setting `agyRestartGapSec`). */
export const AGY_RESTART_GAP_SEC = 90;

/** The end of the last Antigravity run, as {@link agyRestartWait} needs it. */
export interface AgyRunEnd {
  startedAt: number;
  endedAt: number;
  /** The task's status when the run ended (done, partial, failed, deferred-quota…). */
  status: string;
}

/**
 * How long the next Antigravity start must still wait: only after a quick failure (a run under
 * {@link AGY_SHORT_RUN_MS} that did not end done), and only within the gap after it ended.
 *
 * @param last - The last run's end, if any ran since KesherAI started.
 * @param now - The time now (ms).
 * @param gapSec - The gap in seconds (0 turns the wait off; absent: {@link AGY_RESTART_GAP_SEC}).
 * @returns Milliseconds left to wait; 0 when a start may go now.
 */
export function agyRestartWait(last: AgyRunEnd | undefined, now: number, gapSec: number = AGY_RESTART_GAP_SEC): number {
  if (!last || gapSec <= 0 || last.status === "done") return 0;
  if (last.endedAt - last.startedAt >= AGY_SHORT_RUN_MS) return 0;
  return Math.max(0, last.endedAt + gapSec * 1000 - now);
}

/**
 * The `[perf]` line written when an Antigravity run starts, so the PC's load can be measured from main.log.
 *
 * @param o.task - The task id.
 * @param o.running - Antigravity processes running at the start (this one included).
 * @param o.attempt - The task's attempt number.
 */
export function agyStartLine(o: { task: string; running: number; attempt: number }): string {
  return `[perf] agy start task=${o.task} running=${o.running} attempt=${o.attempt}`;
}
