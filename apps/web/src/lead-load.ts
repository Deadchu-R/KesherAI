/**
 * The lead board on a phone or from away: it asks only for the tasks its panel shows (by status), a page at a time,
 * and takes its counts from the server, so no number is smaller than the truth. The computer reads the whole list.
 */
import { INBOX_SUMMARY_PATH } from "./inbox-delta";

/** The statuses the lead board and its panel show: waiting, running, failed and waiting for approval. */
export const LEAD_STATUSES = ["waiting", "queued", "running", "failed", "needs-approval"] as const;

/** Tasks per page, and the most pages one read takes (every waiting and running task is still shown). */
export const LEAD_PAGE = 100;
export const LEAD_MAX_PAGES = 5;

/** One page of the lead board's tasks, from `offset`. */
export const leadBoardPath = (offset: number): string => `${INBOX_SUMMARY_PATH}&status=${LEAD_STATUSES.join(",")}&limit=${LEAD_PAGE}&offset=${offset}`;

/** What the read gives: the tasks, how many the server holds with those statuses, and the server's own counts. */
export interface LeadBoardRead<T> {
  tasks: T[];
  total: number;
  counts?: { tasks?: number };
  /** The first page's whole answer (settings, quota, busy line). */
  head: unknown;
}

interface Page<T> { tasks?: T[]; total?: number; counts?: { tasks?: number } }

/**
 * Reads the lead board's tasks page by page until the server's total is reached (or the page cap).
 *
 * @param get - Reads one path (the `api` helper).
 * @returns The tasks and the server's counts, or undefined when the first page fails.
 */
export async function readLeadBoard<T extends { id: string }>(get: (path: string) => Promise<unknown>): Promise<LeadBoardRead<T> | undefined> {
  const first = (await get(leadBoardPath(0)).catch(() => undefined)) as (Page<T> & Record<string, unknown>) | undefined;
  if (!first || !Array.isArray(first.tasks)) return undefined;
  const tasks: T[] = [...first.tasks];
  const total = typeof first.total === "number" ? Math.max(first.total, tasks.length) : tasks.length;
  for (let page = 1; page < LEAD_MAX_PAGES && tasks.length < total; page++) {
    const next = (await get(leadBoardPath(page * LEAD_PAGE)).catch(() => undefined)) as Page<T> | undefined;
    if (!next || !Array.isArray(next.tasks) || !next.tasks.length) break;
    const seen = new Set(tasks.map((t) => t.id));
    tasks.push(...next.tasks.filter((t) => !seen.has(t.id)));
  }
  return { tasks, total, ...(first.counts ? { counts: first.counts } : {}), head: first };
}

/**
 * The panel's numbers never fall under the server's: a read that stopped at the page cap leaves the rest of the
 * waiting tasks uncounted, so the shortfall is added to the first waiting group.
 *
 * @param panel - The panel built from the tasks read.
 * @param read - The read (its `total` is what the server holds).
 * @returns The panel with the shortfall counted.
 */
export function withServerTotal<P extends { waiting: Array<{ count: number }> }>(panel: P, read: { tasks: unknown[]; total: number }): P {
  const missing = read.total - read.tasks.length;
  if (missing <= 0 || !panel.waiting.length) return panel;
  return { ...panel, waiting: panel.waiting.map((w, i) => (i === 0 ? { ...w, count: w.count + missing } : w)) };
}
