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
});
