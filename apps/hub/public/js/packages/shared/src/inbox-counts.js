/**
 * The small counts object of `GET /api/task-inbox` (2026-12): the number on every top tab and category chip of the Task
 * inbox page. It rides on the light payload, so the page's own poll (3 s, ETag) keeps the numbers live.
 */
import { TASK_CATEGORIES } from "./task-category.js";
/** The task statuses that count as open: the work is not finished and not refused. */
const OPEN = new Set(["waiting", "queued", "running", "deferred-quota", "waiting-batch"]);
/**
 * The counts of the inbox page.
 *
 * @param tasks - The inbox tasks (status, kind, category).
 * @param prompts - The Gemini research prompts (status, deep); empty when the reader is off.
 * @returns The numbers for the tabs and category chips.
 */
export function inboxCounts(tasks, prompts = []) {
    const open = tasks.filter((t) => OPEN.has(t.status));
    const categories = {};
    for (const t of open) {
        const c = TASK_CATEGORIES.find((k) => k === t.category);
        if (c)
            categories[c] = (categories[c] ?? 0) + 1;
    }
    const waiting = prompts.filter((p) => p.status === "not-sent" || p.status === "sent" || p.status === "scheduled");
    return {
        tasks: open.length,
        research: waiting.filter((p) => !p.deep).length,
        deep: waiting.filter((p) => p.deep).length,
        code: open.filter((t) => t.kind === "code").length,
        gcode: open.filter((t) => t.runBy === "gemini-chat").length,
        categories,
    };
}
