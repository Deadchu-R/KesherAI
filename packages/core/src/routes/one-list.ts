import type { FastifyInstance } from "fastify";
import { oneListReport, parseWorkList, type InboxTaskView, type OneListItem, type OneListReport, type OneListTask } from "@kesher/shared";
import type { TaskInbox } from "../inbox-runner.js";

/** The board's tasks as the report reads them (the saved category, the text where a WORK_LIST anchor may be named). */
export function oneListTasksOf(tasks: readonly InboxTaskView[]): OneListTask[] {
  return tasks.map((t) => ({ id: t.id, title: t.title, notes: [t.goal, t.note].filter(Boolean).join("\n"), status: t.status, category: t.category }));
}

/** WORK_LIST items in the report's shape: the category is the number in the heading ("Backlog 12 – …"), else empty. */
export function oneListItemsOf(markdown: string): OneListItem[] {
  return parseWorkList(markdown).map((i) => ({
    id: i.id,
    category: /^\s*(?:backlog\s+)?(0a2|0a|0b|0c|1[0-7]|[1-9])\b/i.exec(i.section)?.[1]?.toLowerCase() ?? "",
    status: i.status === "done" ? "done" : i.status === "doing" ? "partial" : "todo",
    title: i.title,
  }));
}

/**
 * "One list" report (WORK_LIST 0a): what does not line up between the board and the work list. Read-only. Works from the
 * phone (remote) like the other task-inbox routes.
 *
 * - GET /api/task-inbox/one-list → `{ workList: boolean, report }`; `workList` is false when docs/WORK_LIST.md could not
 *   be read, and then `report.itemsWithoutTask` is empty (only the category findings are real).
 *
 * @param app - Fastify instance.
 * @param inbox - The inbox.
 */
export async function oneListRoutes(app: FastifyInstance, inbox: TaskInbox): Promise<void> {
  app.get("/api/task-inbox/one-list", async (): Promise<{ workList: boolean; report: OneListReport }> => {
    const text = await inbox.workList().catch(() => undefined);
    const tasks = oneListTasksOf(await inbox.list());
    return { workList: text !== undefined, report: oneListReport(text === undefined ? [] : oneListItemsOf(text), tasks) };
  });
}
