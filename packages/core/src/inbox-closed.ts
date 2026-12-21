import type { InboxStatus, InboxTaskView } from "@kesher/shared";

/** How many tasks the PC's list keeps. */
export const MAX_TASKS = 300;
/** How many closed task ids the ledger keeps (it outlives the capped list, so an evicted task never comes back as new). */
export const MAX_CLOSED_IDS = 5000;

/** A closed task this young is dropped only when no older closed task is left to drop (3 days). */
const RECENT_MS = 3 * 24 * 3_600_000;
/** A failed or partial task is kept this long after it ended, even when the list is over its cap (30 days). */
const UNFINISHED_KEEP_MS = 30 * 24 * 3_600_000;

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
 * Keeps the list to {@link MAX_TASKS}: the oldest done, skipped or declined tasks go first; an open task (waiting, queued, running,
 * asking, deferred) is never dropped, and a failed or partial one is kept for 30 days, so the list may stay longer than the cap when everything in it is open.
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
  // A task that closed in the last 3 days goes last: it was found by id and then gone (r-20261219-90/-83/-97/-65).
  const fresh = (t: InboxTaskView): boolean => (t.endedAt ?? t.addedAt ?? 0) > now - RECENT_MS;
  // A failed or partial task is unfinished work (21.12: DeskDive r-20261218-15/-16 and r-20261215-85 were dropped as "closed"
  // and vanished from the board). It stays for 30 days after it ended, even over the cap, and goes after every other kind.
  const unfinished = (t: InboxTaskView): boolean => t.status === "failed" || t.status === "partial";
  const keptLong = (t: InboxTaskView): boolean => unfinished(t) && (t.endedAt ?? t.addedAt ?? now) > now - UNFINISHED_KEEP_MS;
  for (const pass of [false, true]) {
    for (const t of tasks) {
      if (over <= 0) break;
      if (isClosedStatus(t.status) && !unfinished(t) && fresh(t) === pass) {
        dropIds.add(t.id);
        over--;
      }
    }
  }
  for (const t of tasks) {
    if (over <= 0) break;
    if (unfinished(t) && !keptLong(t)) {
      dropIds.add(t.id);
      over--;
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
