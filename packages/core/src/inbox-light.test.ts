import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { etagMatches, etagOf, lightTask, LIGHT_GOAL_CHARS } from "./inbox-light.js";
import { taskInboxRoutes } from "./routes/task-inbox.js";
import type { TaskInbox } from "./inbox-runner.js";
import type { KesherServices } from "./services.js";

/** A task as big as the real ones: a long goal, a diff, a step log and a report. */
const fat = (i: number) => ({
  id: `t${i}`, title: `Task ${i}`, status: "done", runBy: "claude", branch: `agy/t${i}`, goal: "g".repeat(5000), category: "code",
  diff: "+x\n".repeat(20_000), summary: "s".repeat(4000), researchReport: "r".repeat(30_000), stepLog: Array.from({ length: 40 }, (_, n) => ({ n })),
  decisions: [{ verdict: "allow" }], files: [{ path: "a.ts", added: 1, removed: 0 }], checks: [{ name: "lint", ok: true }], plan: [{ content: "x", status: "completed" }],
});

test("lightTask drops what only the task page shows and cuts the goal", () => {
  const l = lightTask(fat(1) as never) as Record<string, unknown>;
  for (const k of ["diff", "summary", "researchReport", "stepLog", "decisions", "files", "checks"]) assert.equal(l[k], undefined, k);
  assert.equal((l.goal as string).length, LIGHT_GOAL_CHARS);
  assert.equal(l.title, "Task 1");
  assert.ok(l.plan, "plan stays: the card's step meter uses it");
});

test("GET /api/task-inbox is light, tagged, and answers 304 to an unchanged poll", async () => {
  const tasks = Array.from({ length: 60 }, (_, i) => fat(i));
  const inbox = { state: async () => ({ tasks }) } as unknown as TaskInbox;
  const app = Fastify();
  await taskInboxRoutes(app, { agentLabels: undefined, paths: { root: "." } } as unknown as KesherServices, inbox);
  const light = await app.inject({ method: "GET", url: "/api/task-inbox" });
  const full = await app.inject({ method: "GET", url: "/api/task-inbox?full=1" });
  assert.equal(light.statusCode, 200);
  assert.ok(light.body.length < 120_000, `light list was ${light.body.length} bytes`);
  assert.ok(full.body.length > light.body.length * 20, "the full list is far bigger");
  const etag = String(light.headers.etag);
  assert.match(etag, /^W\/"/);
  const again = await app.inject({ method: "GET", url: "/api/task-inbox", headers: { "if-none-match": etag } });
  assert.equal(again.statusCode, 304);
  assert.equal(again.body, "");
  const other = await app.inject({ method: "GET", url: "/api/task-inbox", headers: { "if-none-match": 'W/"nope"' } });
  assert.equal(other.statusCode, 200);
  await app.close();
});

test("etagOf is stable per body and etagMatches reads the header list", () => {
  assert.equal(etagOf("a"), etagOf("a"));
  assert.notEqual(etagOf("a"), etagOf("b"));
  assert.ok(etagMatches(`W/"x", ${etagOf("a")}`, etagOf("a")));
  assert.ok(!etagMatches(undefined, etagOf("a")));
});
