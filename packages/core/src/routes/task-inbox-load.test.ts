import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { taskInboxRoutes } from "./task-inbox.js";
import type { TaskInbox } from "../inbox-runner.js";
import type { KesherServices } from "../services.js";

/** A small task row. */
const row = (i: number) => ({ id: `t${i}`, title: `Task ${i}`, status: "waiting", runBy: "claude", goal: "g", category: "code" });

/** A gate the test opens itself, so overlapping polls are certain and no timer is involved. */
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

test("polls that overlap share one state read and one research-prompt read (work bound, not a time bound)", async () => {
  const g = gate();
  let stateReads = 0;
  let promptReads = 0;
  const tasks = Array.from({ length: 300 }, (_, i) => row(i));
  const inbox = { state: async () => { stateReads++; await g.p; return { tasks }; } } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox, async () => { promptReads++; return []; });
  const polls = Array.from({ length: 12 }, () => app.inject({ method: "GET", url: "/api/task-inbox?fields=summary" }));
  // The state reads are all started in the same tick; open the gate once they are waiting.
  while (stateReads === 0) await new Promise((r) => setImmediate(r));
  g.open();
  const answers = await Promise.all(polls);
  assert.ok(answers.every((a) => a.statusCode === 200));
  assert.equal(stateReads, 1, "twelve overlapping polls read the inbox state once");
  // Later polls inside the period reuse the prompt count.
  await app.inject({ method: "GET", url: "/api/task-inbox?fields=summary" });
  assert.equal(promptReads, 1);
});

test("the first screen is a page: only `limit` tasks are shaped and sent, with the total", async () => {
  const tasks = Array.from({ length: 500 }, (_, i) => row(i));
  const inbox = { state: async () => ({ tasks }) } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const r = (await app.inject({ method: "GET", url: "/api/task-inbox?fields=summary&limit=30&offset=0" })).json() as { tasks: unknown[]; total: number };
  assert.equal(r.tasks.length, 30);
  assert.equal(r.total, 500);
});
