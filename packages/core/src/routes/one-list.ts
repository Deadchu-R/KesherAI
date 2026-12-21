import type { FastifyInstance } from "fastify";
import { oneListReport, workListDrafts, type InboxTaskView, type OneListReport, type WorkListDraft } from "@kesher/shared";
import type { TaskInbox } from "../inbox-runner.js";
import { oneListItemsOf, oneListTasksOf } from "../one-list-inputs.js";

/** The most tasks one sync call makes (each new task may start to run at once). */
export const MAX_SYNC_TASKS = 5;

/**
 * "One list" report (WORK_LIST 0a): what does not line up between the board and the work list. Read-only. Works from the
 * phone (remote) like the other task-inbox routes.
 *
 * - GET /api/task-inbox/one-list → `{ workList: boolean, report }`; `workList` is false when docs/WORK_LIST.md could not
 *   be read, and then `report.itemsWithoutTask` is empty (only the category findings are real).
 * - GET /api/task-inbox/one-list/drafts → `{ drafts }`: the tasks the work list still lacks, in category order.
 * - POST /api/task-inbox/one-list/sync `{ limit?: 1–5 }` → `{ added: [{ id, itemId, title }], failed: [{ itemId, error }] }`:
 *   adds the first drafts to the board (default 1). Only when asked: a new task may start to run at once.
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

  const drafts = async (): Promise<WorkListDraft[]> => {
    const text = await inbox.workList().catch(() => undefined);
    return text === undefined ? [] : workListDrafts(text, await inbox.list());
  };
  app.get("/api/task-inbox/one-list/drafts", async () => ({ drafts: await drafts() }));

  // One sync at a time: two at once would read the same board and add the same item twice.
  let running: Promise<unknown> = Promise.resolve();
  app.post<{ Body: { limit?: number } | undefined }>("/api/task-inbox/one-list/sync", async (req) => {
    const limit = Math.min(MAX_SYNC_TASKS, Math.max(1, Math.round(Number(req.body?.limit) || 1)));
    const run = running.then(async () => {
      const added: Array<{ id: string; itemId: string; title: string }> = [];
      const failed: Array<{ itemId: string; error: string }> = [];
      for (const d of (await drafts()).slice(0, limit)) {
        try {
          const t: InboxTaskView = await inbox.add({ title: d.title, goal: d.goal, category: d.category, source: "docs/WORK_LIST.md" });
          added.push({ id: t.id, itemId: d.itemId, title: d.title });
        } catch (e) {
          failed.push({ itemId: d.itemId, error: (e as Error).message.slice(0, 200) });
        }
      }
      return { added, failed };
    });
    running = run.catch(() => undefined);
    return run;
  });
}
