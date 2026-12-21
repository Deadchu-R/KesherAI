/**
 * "One list" report (WORK_LIST category 0a, step 3): compares the parsed WORK_LIST items with the board's tasks and
 * lists what does not line up. Pure and read-only (no I/O, nothing is changed); the board's data shape is untouched.
 */
import { categoryFromTitle, categoryRank, isTaskCategory, type TaskCategory } from "./task-category.js";

/** One WORK_LIST item, as `tools/worklist-items.mjs` parses it (only the fields used here). */
export interface OneListItem {
  /** Stable anchor, e.g. `0a/one-list/build-it`. */
  id: string;
  category: string;
  status: "done" | "todo" | "partial";
  title: string;
}

/** A board task, as much as the report needs. */
export interface OneListTask {
  id: string;
  title?: string;
  notes?: string;
  status: string;
  category?: string;
}

/** The findings. */
export interface OneListReport {
  /** Open WORK_LIST items (not done) that no board task points to. */
  itemsWithoutTask: OneListItem[];
  /** Board tasks with no category (none saved, none in the title). */
  tasksWithoutCategory: OneListTask[];
  /** Running tasks whose category comes after a category that still has a waiting task. */
  outOfOrder: Array<{ task: OneListTask; category: TaskCategory; waitingCategory: TaskCategory }>;
  /** Tasks still on the board that belong to no WORK_LIST item (the "Not in WORK_LIST" bucket); empty without a list. */
  tasksNotInWorkList: OneListTask[];
}

/** Statuses of closed tasks: they no longer have to belong to an item. */
const CLOSED = new Set(["done", "skipped", "declined"]);

/** Whether the list names the task's id anywhere (`r-20261221-2` is not named by `r-20261221-23`). */
export function namesTaskId(listText: string, id: string): boolean {
  const safe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${safe}(?![\\w])`).test(listText);
}

const WAITING = new Set(["queued", "waiting", "pending", "todo", "inbox"]);

/** A task's category without guessing: the saved id, else the number its title starts with. */
function knownCategory(t: OneListTask): TaskCategory | undefined {
  return t.category && isTaskCategory(t.category) ? t.category : categoryFromTitle(t.title);
}

function norm(s: string | undefined): string {
  return (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Whether the task belongs to the item: the item's anchor is in its notes, or the item's title is in its title. */
function matches(t: OneListTask, it: OneListItem): boolean {
  if (t.notes && t.notes.includes(it.id)) return true;
  const title = norm(it.title);
  return title.length >= 8 && norm(t.title).includes(title);
}

/**
 * Builds the report.
 *
 * @param items - Parsed WORK_LIST items.
 * @param tasks - The board's task summaries.
 * @param listText - The whole WORK_LIST.md: a task whose id it names belongs to the list.
 * @returns What is missing, uncategorised, running out of category order or not in the list.
 */
export function oneListReport(items: readonly OneListItem[], tasks: readonly OneListTask[], listText = ""): OneListReport {
  const itemsWithoutTask = items.filter((it) => it.status !== "done" && !tasks.some((t) => matches(t, it)));
  const tasksWithoutCategory = tasks.filter((t) => !knownCategory(t));
  let firstWaiting: TaskCategory | undefined;
  for (const t of tasks) {
    const c = WAITING.has(t.status) ? knownCategory(t) : undefined;
    if (c && (!firstWaiting || categoryRank(c) < categoryRank(firstWaiting))) firstWaiting = c;
  }
  const outOfOrder: OneListReport["outOfOrder"] = [];
  if (firstWaiting) {
    for (const t of tasks) {
      const c = t.status === "running" ? knownCategory(t) : undefined;
      if (c && categoryRank(c) > categoryRank(firstWaiting)) outOfOrder.push({ task: t, category: c, waitingCategory: firstWaiting });
    }
  }
  const tasksNotInWorkList = items.length ? tasks.filter((t) => !CLOSED.has(t.status) && !items.some((it) => matches(t, it)) && !namesTaskId(listText, t.id)) : [];
  return { itemsWithoutTask, tasksWithoutCategory, outOfOrder, tasksNotInWorkList };
}
