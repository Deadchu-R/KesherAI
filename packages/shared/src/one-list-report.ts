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

/** The three findings. */
export interface OneListReport {
  /** Open WORK_LIST items (not done) that no board task points to. */
  itemsWithoutTask: OneListItem[];
  /** Board tasks with no category (none saved, none in the title). */
  tasksWithoutCategory: OneListTask[];
  /** Running tasks whose category comes after a category that still has a waiting task. */
  outOfOrder: Array<{ task: OneListTask; category: TaskCategory; waitingCategory: TaskCategory }>;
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
 * @returns What is missing, uncategorised or running out of category order.
 */
export function oneListReport(items: readonly OneListItem[], tasks: readonly OneListTask[]): OneListReport {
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
  return { itemsWithoutTask, tasksWithoutCategory, outOfOrder };
}
