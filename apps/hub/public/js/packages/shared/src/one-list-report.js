/**
 * "One list" report (WORK_LIST category 0a, step 3): compares the parsed WORK_LIST items with the board's tasks and
 * lists what does not line up. Pure and read-only (no I/O, nothing is changed); the board's data shape is untouched.
 */
import { categoryFromTitle, categoryRank, isTaskCategory } from "./task-category.js";
/** Statuses of closed tasks: they no longer have to belong to an item. */
const CLOSED = new Set(["done", "skipped", "declined"]);
/** Whether the list names the task's id anywhere (`r-20261221-2` is not named by `r-20261221-23`). */
export function namesTaskId(listText, id) {
    const safe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\w-])${safe}(?![\\w])`).test(listText);
}
const WAITING = new Set(["queued", "waiting", "pending", "todo", "inbox"]);
/** A task's category without guessing: the saved id, else the number its title starts with. */
function knownCategory(t) {
    return t.category && isTaskCategory(t.category) ? t.category : categoryFromTitle(t.title);
}
function norm(s) {
    return (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}
/** Whether the task belongs to the item: the item's anchor is in its notes, or the item's title is in its title. */
function matches(t, it) {
    if (t.notes && t.notes.includes(it.id))
        return true;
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
export function oneListReport(items, tasks, listText = "") {
    const itemsWithoutTask = items.filter((it) => it.status !== "done" && !tasks.some((t) => matches(t, it)));
    const tasksWithoutCategory = tasks.filter((t) => !knownCategory(t));
    let firstWaiting;
    for (const t of tasks) {
        const c = WAITING.has(t.status) ? knownCategory(t) : undefined;
        if (c && (!firstWaiting || categoryRank(c) < categoryRank(firstWaiting)))
            firstWaiting = c;
    }
    const outOfOrder = [];
    if (firstWaiting) {
        for (const t of tasks) {
            const c = t.status === "running" ? knownCategory(t) : undefined;
            if (c && categoryRank(c) > categoryRank(firstWaiting))
                outOfOrder.push({ task: t, category: c, waitingCategory: firstWaiting });
        }
    }
    const tasksNotInWorkList = items.length ? tasks.filter((t) => !CLOSED.has(t.status) && !items.some((it) => matches(t, it)) && !namesTaskId(listText, t.id)) : [];
    return { itemsWithoutTask, tasksWithoutCategory, outOfOrder, tasksNotInWorkList };
}
