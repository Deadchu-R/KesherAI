/**
 * "One list" sync (WORK_LIST category 0a): what the board changes in `docs/WORK_LIST.md`. Pure (no I/O): the caller
 * reads and writes the file (`tools/sync-worklist.mjs`).
 */
import { namesTaskId } from "./one-list-report.js";
import { workListLines } from "./work-list.js";

/** A board task, as much as the marks need. */
export interface SyncTask {
  id: string;
  status: string;
  goal?: string;
  note?: string;
  notes?: string;
  /** The task's work is on main (research reports that KesherAI merged itself). */
  merged?: string;
}

/** One change to the work list. */
export interface WorkListMark {
  /** The item's id (`w-…`). */
  itemId: string;
  /** The tasks that ended done for it. */
  taskIds: string[];
  to: "✅" | "🟨";
  /** The item's line (0-based). */
  line: number;
}

/** Whether the text names the item's id (`w-abc` does not count for `w-abc-2`). */
export function namesItem(text: string, itemId: string): boolean {
  return new RegExp(`(?<![\\w-])${itemId}(?![\\w-])`).test(text);
}

const textOf = (t: SyncTask): string => [t.goal, t.note, t.notes].filter(Boolean).join("\n");

/**
 * Marks the items whose tasks ended done. A task belongs to an item only when its text names the item's id (no
 * guessing by title). The mark is ✅ only when every task of the item is done and on main; otherwise 🟨 (built, still to
 * be checked). Items already ✅, waiting for the owner (👤) or paused (⏸) are not touched, and a task the list already
 * names is not added again (so running it twice changes nothing).
 *
 * @param markdown - The contents of `docs/WORK_LIST.md`.
 * @param tasks - The board's tasks.
 * @param when - `date` (`DD.MM`) and, when the work is in a build, its `release` number.
 * @returns The new text and what changed.
 */
export function markWorkList(markdown: string, tasks: readonly SyncTask[], when: { date: string; release?: string }): { text: string; marks: WorkListMark[] } {
  const lines = markdown.split("\n");
  const marks: WorkListMark[] = [];
  for (const item of workListLines(markdown, { partial: true })) {
    if (item.status !== "next" && item.status !== "doing") continue;
    const own = tasks.filter((t) => namesItem(textOf(t), item.id));
    const fresh = own.filter((t) => t.status === "done" && !namesTaskId(markdown, t.id));
    if (!fresh.length) continue;
    const to = own.every((t) => t.status === "done" && t.merged) ? "✅" : "🟨";
    const taskIds = fresh.map((t) => t.id);
    const [body, cr] = lines[item.line]!.endsWith("\r") ? [lines[item.line]!.slice(0, -1), "\r"] : [lines[item.line]!, ""];
    const shipped = when.release ? `release ${when.release}` : "not released";
    lines[item.line] = `${body.replace(/(✅|🔨|⬜|🟨)️?/u, to)} (${to} ${when.date}: done by ${taskIds.join(", ")}; ${shipped})${cr}`;
    marks.push({ itemId: item.id, taskIds, to, line: item.line });
  }
  return { text: lines.join("\n"), marks };
}
