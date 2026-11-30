/**
 * The Runs page's pure rules (RunsPage.tsx): the list's runs become the page's rows, and the list's URL. One task that
 * ran several times (a retry, a failover to another executor/model: runs with the same taskId) is one row with its
 * attempts under it; the archived view asks the server for the runs it leaves out by default (GET /api/runs?archived=1).
 */
import type { RunView } from "@kesher/shared";

/**
 * The Runs page's list URL: the newest runs, or the archived ones the page's "Archived" toggle asks for.
 *
 * @param archived - Whether to ask for the archived runs.
 * @returns The URL to fetch.
 */
export function runsListUrl(archived: boolean): string {
  return archived ? "/api/runs?limit=200&archived=1" : "/api/runs?limit=200";
}

/**
 * The page's rows: runs of one task (same taskId) as one group, so the newest attempt is the row and the older ones go
 * under it. A run without a taskId stays a group of its own.
 *
 * @param runs - The list as GET /api/runs returns it.
 * @returns The groups, each newest first, the groups themselves newest first.
 */
export function groupRuns(runs: readonly RunView[]): RunView[][] {
  const groups = new Map<string, RunView[]>();
  for (const r of runs) {
    const key = r.taskId ? `task:${r.taskId}` : `run:${r.id}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  const out = [...groups.values()];
  for (const g of out) g.sort((a, b) => b.startedAt - a.startedAt);
  return out.sort((a, b) => b[0]!.startedAt - a[0]!.startedAt);
}
