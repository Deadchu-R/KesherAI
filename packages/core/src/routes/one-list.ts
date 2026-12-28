import type { FastifyInstance } from "fastify";
import { heldDrafts, openWorkItems, oneListReport, workListDrafts, type InboxTaskView, type OneListReport, type WorkListDraft } from "@kesher/shared";
import type { TaskEngine } from "../inbox-engine.js";
import { isLocalRequest } from "../auth.js";
import { oneListItemsOf, oneListTasksOf, rollupTasksOf } from "../one-list-inputs.js";
import { draftsFromKesherd, reportFromKesherd } from "../kesherd-one-list.js";
import type { KesherdServices } from "../kesherd-port.js";

/** The most tasks one sync call makes (each new task may start to run at once). */
export const MAX_SYNC_TASKS = 5;

/** The most held tasks one confirmed call makes, and the most open tasks the board may then hold (of its 300, the rest keeps the finished ones the estimate measures). */
export const MAX_HELD_BATCH = 50;
export const MAX_HELD_OPEN = 200;

/**
 * "One list" report (WORK_LIST 0a): what does not line up between the board and the work list. Read-only. Works from the
 * phone (remote) like the other task-inbox routes.
 *
 * - GET /api/task-inbox/one-list → `{ workList: boolean, report }`; `workList` is false when docs/WORK_LIST.md could not
 *   be read, and then `report.itemsWithoutTask` is empty (only the category findings are real).
 * - GET /api/task-inbox/one-list/drafts → `{ drafts }`: the tasks the work list still lacks, in category order.
 * - POST /api/task-inbox/one-list/sync `{ limit?: 1–5 }` → `{ added: [{ id, itemId, title }], joined: [id], failed: [{ itemId, error }] }`
 *   (`joined`: an open task of the same design screen that took the item's change instead of a new task):
 *   adds the first drafts to the board (default 1). Only when asked: a new task may start to run at once.
 * - GET /api/task-inbox/one-list/held → `{ missing, room, batch, titles }`: the held tasks that could be made.
 * - POST /api/task-inbox/one-list/held `{ confirm: true }` (this computer only) → `{ added, joined, failed, left }`: makes up to
 *   {@link MAX_HELD_BATCH} of them HELD: they never start until released.
 *
 * @param app - Fastify instance.
 * @param inbox - The inbox.
 * @param s - The services, to ask kesherd for the report and drafts (none: never).
 */
export async function oneListRoutes(app: FastifyInstance, inbox: TaskEngine, s?: KesherdServices): Promise<void> {
  app.get("/api/task-inbox/one-list", async (): Promise<{ workList: boolean; report: OneListReport }> => {
    const text = await inbox.workList().catch(() => undefined);
    const tasks = oneListTasksOf(await inbox.list());
    // Without a list there is nothing to match, so the app answers at once.
    const moved = s && text !== undefined ? await reportFromKesherd(s, text, tasks) : undefined;
    return { workList: text !== undefined, report: moved ?? oneListReport(text === undefined ? [] : oneListItemsOf(text), tasks, text) };
  });

  const drafts = async (): Promise<WorkListDraft[]> => {
    const text = await inbox.workList().catch(() => undefined);
    if (text === undefined) return [];
    const tasks = await inbox.list();
    return (s && (await draftsFromKesherd(s, text, tasks))) ?? workListDrafts(text, tasks);
  };
  app.get("/api/task-inbox/one-list/drafts", async () => ({ drafts: await drafts() }));

  // One sync at a time: two at once would read the same board and add the same item twice.
  let running: Promise<unknown> = Promise.resolve();
  app.post<{ Body: { limit?: number } | undefined }>("/api/task-inbox/one-list/sync", async (req) => {
    const limit = Math.min(MAX_SYNC_TASKS, Math.max(1, Math.round(Number(req.body?.limit) || 1)));
    const run = running.then(async () => {
      const added: Array<{ id: string; itemId: string; title: string }> = [];
      const joined: string[] = [];
      const failed: Array<{ itemId: string; error: string }> = [];
      for (const d of (await drafts()).slice(0, limit)) {
        try {
          const t: InboxTaskView = await inbox.add({ title: d.title, goal: d.goal, category: d.category, source: "docs/WORK_LIST.md" });
          if (t.existing) joined.push(t.id);
          else added.push({ id: t.id, itemId: d.itemId, title: d.title });
        } catch (e) {
          failed.push({ itemId: d.itemId, error: (e as Error).message.slice(0, 200) });
        }
      }
      return { added, joined, failed };
    });
    running = run.catch(() => undefined);
    return run;
  });

  const held = async () => {
    const text = await inbox.workList().catch(() => undefined);
    const tasks = await inbox.list();
    const all = text === undefined ? [] : heldDrafts(openWorkItems(text), rollupTasksOf(tasks, new Map()));
    const open = tasks.filter((t) => !["done", "skipped", "declined"].includes(t.status)).length;
    return { all, room: Math.max(0, MAX_HELD_OPEN - open) };
  };
  app.get("/api/task-inbox/one-list/held", async () => {
    const { all, room } = await held();
    return { missing: all.length, room, batch: Math.min(all.length, room, MAX_HELD_BATCH), titles: all.slice(0, 5).map((d) => d.title) };
  });
  app.post<{ Body: { confirm?: boolean } | undefined }>("/api/task-inbox/one-list/held", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Held tasks are made on the computer itself." });
    if (req.body?.confirm !== true) return reply.code(400).send({ error: "confirm: true is needed." });
    const run = running.then(async () => {
      const { all, room } = await held();
      const added: string[] = [];
      const joined: string[] = [];
      const failed: Array<{ itemId: string; error: string }> = [];
      for (const d of all.slice(0, Math.min(room, MAX_HELD_BATCH))) {
        try {
          const t = await inbox.add({ title: d.title, goal: d.goal, category: d.category, size: d.size, kind: "code", source: "docs/WORK_LIST.md", held: true });
          (t.existing ? joined : added).push(t.id);
        } catch (e) {
          failed.push({ itemId: d.itemId, error: (e as Error).message.slice(0, 200) });
        }
      }
      return { added, joined, failed, left: all.length - added.length - joined.length };
    });
    running = run.catch(() => undefined);
    return run;
  });
}
