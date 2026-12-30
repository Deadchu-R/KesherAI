import type { InboxStatus, InboxTaskView } from "@kesher/shared";

/** How many tasks the PC's list keeps. */
export const MAX_TASKS = 300;
/** How many closed task ids the ledger keeps (it outlives the capped list, so an evicted task never comes back as new). */
export const MAX_CLOSED_IDS = 5000;

/** A closed task this young is dropped only when no older closed task is left to drop (3 days). */
const RECENT_MS = 3 * 24 * 3_600_000;
/** A failed or partial task stays on the board this long (30 days): it is work nobody has seen finished. */
export const KEEP_FAILED_MS = 30 * 24 * 3_600_000;

/** Statuses that are over for good (a task waiting for quota still has work to do, so it is open). */
const CLOSED = new Set<InboxStatus>(["done", "partial", "failed", "declined", "skipped"]);

/**
 * Whether a task is closed (finished, failed, declined or skipped) and so may leave the list.
 *
 * @param s - The status.
 */
export function isClosedStatus(s: InboxStatus): boolean {
  return CLOSED.has(s);
}

/**
 * Keeps the list to {@link MAX_TASKS}: the oldest CLOSED tasks go first; an open task (waiting, queued, running,
 * asking, deferred) is never dropped, so the list may stay longer than the cap when everything in it is open.
 * (30.11: cutting the oldest of any kind dropped closed and open ones alike.)
 *
 * @param tasks - The list, oldest first.
 * @param max - The cap.
 * @returns The kept list (same order) and the dropped tasks.
 */
export function capTasks(tasks: readonly InboxTaskView[], max = MAX_TASKS, now = Date.now()): { kept: InboxTaskView[]; dropped: InboxTaskView[] } {
  let over = tasks.length - max;
  if (over <= 0) return { kept: [...tasks], dropped: [] };
  const dropIds = new Set<string>();
  const at = (t: InboxTaskView): number => t.endedAt ?? t.addedAt ?? 0;
  // A failed or partial task is unfinished work (21.12: DeskDive r-20261218-15/-16 and r-20261215-85 were dropped as "closed"
  // and vanished from the board). It is NEVER dropped within 30 days of its end, even over the cap.
  const unfinished = (t: InboxTaskView): boolean => t.status === "failed" || t.status === "partial";
  const young = (t: InboxTaskView): boolean => unfinished(t) && at(t) > now - KEEP_FAILED_MS;
  // Drop order: old closed, then failures older than 30 days, then closed in the last 3 days (found by id and then gone,
  // r-20261219-90/-83/-97/-65). A failure younger than 30 days is not in the order at all.
  const rank = (t: InboxTaskView): number => (unfinished(t) ? 1 : at(t) > now - RECENT_MS ? 2 : 0);
  for (const pass of [0, 1, 2]) {
    for (const t of tasks) {
      if (over <= 0) break;
      if (isClosedStatus(t.status) && !young(t) && rank(t) === pass) {
        dropIds.add(t.id);
        over--;
      }
    }
  }
  return { kept: tasks.filter((t) => !dropIds.has(t.id)), dropped: tasks.filter((t) => dropIds.has(t.id)) };
}

/**
 * Adds ids to the closed-ids ledger (no repeats, newest last, at most {@link MAX_CLOSED_IDS}).
 *
 * @param ledger - The ledger so far.
 * @param ids - Ids to add.
 * @returns The new ledger.
 */
export function rememberClosed(ledger: readonly string[] | undefined, ids: Iterable<string>): string[] {
  const seen = new Set(ledger ?? []);
  const out = [...(ledger ?? [])];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out.length > MAX_CLOSED_IDS ? out.slice(-MAX_CLOSED_IDS) : out;
}

/**
 * Reads the status and the note out of a result file (`results/<id>.md`, see resultFileText).
 *
 * @param text - The file.
 * @returns The status (one of the closed ones, or deferred-quota) and the summary; undefined when it says neither.
 */
export function parseResultFile(text: string): { status: InboxStatus; note?: string } | undefined {
  const status = /^status:\s*([a-z-]+)\s*$/m.exec(text)?.[1] as InboxStatus | undefined;
  if (!status || !(isClosedStatus(status) || status === "deferred-quota")) return undefined;
  const summary = /^## Summary\r?\n([\s\S]*?)(?:\r?\n## |\s*$)/m.exec(text)?.[1]?.trim();
  return { status, ...(summary && summary !== "(none)" ? { note: summary } : {}) };
}

/**
 * The day in a task id, at its midnight UTC (ms); undefined when the id has none.
 *
 * @param id - The task id, like `r-20261218-15`.
 */
export function idTime(id: string): number | undefined {
  const d = /-(\d{4})(\d{2})(\d{2})-/.exec(id);
  return d ? Date.UTC(+d[1]!, +d[2]! - 1, +d[3]!) : undefined;
}

/**
 * Whether a task id (its date part) is young enough to be brought back by the restore: under {@link KEEP_FAILED_MS} old.
 *
 * @param id - The task id, like `r-20261218-15`.
 * @param now - Now (ms).
 * @returns True when the id has a date and it is within 30 days.
 */
export function restorableAge(id: string, now: number): boolean {
  const at = idTime(id);
  if (at === undefined) return false;
  return at <= now + 2 * 86_400_000 && at >= now - KEEP_FAILED_MS;
}

/** How many tasks one look restores. */
export const RESTORE_PER_LOOK = 20;

/** The ledger of built tasks stays this short (newest last). */
export const MAX_BUILT_IDS = 2000;

/**
 * Whether a task is already built: its id is in the ledger of built tasks, or `docs/WORK_LIST.md` has a done line (✅)
 * that names its id or contains its title. Pure; without the work list text only the ledger counts, so nothing is
 * skipped by guessing.
 *
 * @param task - The task's id and title.
 * @param workList - The text of docs/WORK_LIST.md, or undefined when it cannot be read.
 * @param built - The ledger of built task ids.
 * @returns True when the task must not come back on the board.
 */
export function alreadyBuilt(task: { id: string; title: string }, workList: string | undefined, built: readonly string[] | undefined): boolean {
  if (built?.includes(task.id)) return true;
  if (!workList) return false;
  const title = task.title.trim().toLowerCase();
  for (const line of workList.split(/\r?\n/)) {
    if (!line.includes("✅")) continue;
    const l = line.toLowerCase();
    if (l.includes(task.id.toLowerCase()) || (title.length >= 12 && l.includes(title))) return true;
  }
  return false;
}

/** English and Hebrew ways an agent says the work already exists. */
const BUILT_SAYS = /already (?:built|in main|exists?|done|implemented|there|in place)|nothing to change|no changes? (?:are |is )?(?:needed|required)|כבר קיים|כבר בנוי|כבר מומש|אין מה לשנות/i;

/**
 * Whether the agent's final text says the task is already built (so a run with no changes is done, not failed).
 *
 * @param text - The agent's final text.
 * @returns True when it says so.
 */
export function saysAlreadyBuilt(text: string | undefined): boolean {
  return !!text && BUILT_SAYS.test(text);
}
