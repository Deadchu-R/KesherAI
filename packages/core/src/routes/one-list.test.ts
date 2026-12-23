import { describe, test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { InboxTaskView } from "@kesher/shared";
import type { TaskInbox } from "../inbox-runner.js";
import { oneListItemsOf } from "../one-list-inputs.js";
import { oneListRoutes } from "./one-list.js";

const task = (o: Record<string, unknown>) => ({ goal: "g", status: "waiting", ...o }) as unknown as InboxTaskView;

async function get(workList: string | undefined, tasks: InboxTaskView[]) {
  const app = Fastify();
  await oneListRoutes(app, { workList: async () => workList, list: async () => tasks } as unknown as TaskInbox);
  const res = await app.inject({ method: "GET", url: "/api/task-inbox/one-list" });
  await app.close();
  return res.json() as { workList: boolean; report: { itemsWithoutTask: unknown[]; tasksWithoutCategory: Array<{ id: string }>; outOfOrder: unknown[] } };
}

describe("one-list route", () => {
  test("without a readable WORK_LIST only the category findings are returned", async () => {
    const r = await get(undefined, [task({ id: "a", title: "something" }), task({ id: "b", title: "0a: x", category: "0a" })]);
    assert.equal(r.workList, false);
    assert.deepEqual(r.report.itemsWithoutTask, []);
    assert.deepEqual(r.report.tasksWithoutCategory.map((t) => t.id), ["a"]);
  });

  test("with a WORK_LIST, an open item without a task is listed", async () => {
    const md = "## Backlog 3 – Things\n\n- ⬜ 21.12 Build the unique widget thing for the phone.\n";
    assert.ok(oneListItemsOf(md).length > 0);
    const r = await get(md, [task({ id: "b", title: "0a: x", category: "0a" })]);
    assert.equal(r.workList, true);
    assert.equal(r.report.itemsWithoutTask.length, 1);
  });

  test("sync adds the missing tasks in category order, once, up to the limit", async () => {
    const md = "## Backlog 3 – Things\n\n- ⬜ Build the unique widget thing for the phone.\n- ⬜ Build a second unique gadget for the desk.\n";
    const board: InboxTaskView[] = [];
    const app = Fastify();
    const add = async (t: { title: string; goal: string }) => {
      const made = task({ id: `r-${board.length + 1}`, title: t.title, goal: t.goal });
      board.push(made);
      return made;
    };
    await oneListRoutes(app, { workList: async () => md, list: async () => board, add } as unknown as TaskInbox);
    const sync = () => app.inject({ method: "POST", url: "/api/task-inbox/one-list/sync", payload: {} });
    const [a, b] = await Promise.all([sync(), sync()]);
    assert.equal((a.json() as { added: unknown[] }).added.length, 1);
    assert.equal((b.json() as { added: unknown[] }).added.length, 1);
    assert.deepEqual(board.map((t) => t.title), ["3 – כלים בצ'אט: Build the unique widget thing for the phone.", "3 – כלים בצ'אט: Build a second unique gadget for the desk."]);
    const left = await app.inject({ method: "GET", url: "/api/task-inbox/one-list/drafts" });
    assert.deepEqual(left.json(), { drafts: [] });
    await app.close();
  });
});

describe("held tasks", () => {
  test("made only on a confirmed call, held, never twice", async () => {
    const md = "## Backlog 3 – Things\n\n- ⬜ Build the unique widget thing for the phone.\n- 👤 Choose an account for the thing.\n";
    const board: InboxTaskView[] = [];
    const add = async (t: { title: string; goal: string; held?: boolean }) => {
      const made = task({ id: `r-${board.length + 1}`, title: t.title, goal: t.goal, status: t.held ? "held" : "waiting" });
      board.push(made);
      return made;
    };
    const app = Fastify();
    await oneListRoutes(app, { workList: async () => md, list: async () => board, add } as unknown as TaskInbox);
    const post = (payload: object, remoteAddress = "127.0.0.1") => app.inject({ method: "POST", url: "/api/task-inbox/one-list/held", payload, remoteAddress });
    assert.equal((await post({})).statusCode, 400);
    assert.equal((await post({ confirm: true }, "10.0.0.9")).statusCode, 403);
    assert.equal(board.length, 0);
    const [a, b] = await Promise.all([post({ confirm: true }), post({ confirm: true })]);
    assert.equal((a.json() as { added: string[] }).added.length, 1);
    assert.equal((b.json() as { added: string[] }).added.length, 0);
    assert.deepEqual(board.map((t) => t.status), ["held"]);
    await app.close();
  });
});

describe("held tasks that join an existing one", () => {
  test("a design item whose open task is returned is not counted as added", async () => {
    const md = "## Backlog 3 – Things\n\n- ⬜ Design the unique widget screen for the phone.\n";
    const add = async () => ({ ...task({ id: "r-9", title: "old design" }), existing: true });
    const app = Fastify();
    await oneListRoutes(app, { workList: async () => md, list: async () => [], add } as unknown as TaskInbox);
    const res = await app.inject({ method: "POST", url: "/api/task-inbox/one-list/held", payload: { confirm: true } });
    assert.deepEqual(res.json(), { added: [], joined: ["r-9"], failed: [], left: 0 });
    const sync = (await app.inject({ method: "POST", url: "/api/task-inbox/one-list/sync", payload: {} })).json() as { added: unknown[]; joined: string[] };
    assert.deepEqual([sync.added, sync.joined], [[], ["r-9"]]);
    await app.close();
  });
});
