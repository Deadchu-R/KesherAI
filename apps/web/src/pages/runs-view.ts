/**
 * The Runs page's two client-side rules (RunsPage.tsx): which URL the list loads (the archived runs need
 * `?archived=1`, packages/core routes/runs.ts), and how several runs of one inbox task become one row with its
 * attempts (a retry, or a failover to another executor/model — runs sharing a `taskId`).
 *
 * Pure (no React, no I/O), so `runs-view.test.ts` runs it in `node:test`.
 */
import type { RunView } from "@kesher/shared";

/** One row of the Runs page: a run, and every attempt of its task, newest first. */
export interface RunGroup {
  /** The newest run of the task — the run the row itself shows (a run without a task is its own head). */
  head: RunView;
  /** Every run of the task, newest first, the head included: what "Attempts (n)" lists. */
  attempts: RunView[];
}

/**
 * The runs list URL, with or without the archived runs.
 *
 * @param archived - True for the archived runs (`GET /api/runs` leaves them out unless `archived=1`).
 * @returns The URL to load.
 */
export function runsUrl(archived: boolean): string {
  return `/api/runs?limit=200${archived ? "&archived=1" : ""}`;
}

/**
 * Groups runs by task, for the list's rows: runs of the same inbox task (`taskId`) become one group whose head is
 * the newest attempt; a run without a task stays a group of its own. The list comes newest first (core's `listRuns`
 * sorts by `startedAt`), and that order is kept — a group sits where its newest run was, attempts newest first.
 *
 * @param runs - The runs as the list loaded them, newest first.
 * @returns One group per row, in the order of the rows' heads.
 */
export function groupRuns(runs: readonly RunView[]): RunGroup[] {
  const groups: RunGroup[] = [];
  const byTask = new Map<string, RunGroup>();
  for (const run of runs) {
    if (!run.taskId) {
      groups.push({ head: run, attempts: [run] });
      continue;
    }
    const group = byTask.get(run.taskId);
    if (group) group.attempts.push(run);
    else {
      const made: RunGroup = { head: run, attempts: [run] };
      byTask.set(run.taskId, made);
      groups.push(made);
    }
  }
  return groups;
}
