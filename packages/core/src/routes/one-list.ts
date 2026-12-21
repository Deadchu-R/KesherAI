import type { FastifyInstance } from "fastify";
import { oneListReport, type OneListReport } from "@kesher/shared";
import type { TaskInbox } from "../inbox-runner.js";
import { oneListItemsOf, oneListTasksOf } from "../one-list-inputs.js";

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
    return { workList: text !== undefined, report: oneListReport(text === undefined ? [] : oneListItemsOf(text), tasks, text) };
  });
}
