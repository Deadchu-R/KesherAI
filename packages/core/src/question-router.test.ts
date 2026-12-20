import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { answerStatus, classifyQuestion, planRoute } from "./question-router.js";
import { askRouterRoutes } from "./routes/ask-router.js";
import type { TaskInbox } from "./inbox-runner.js";

const rows = [{ id: "t1", title: "Alpha", status: "running", runBy: "claude" }, { id: "t2", title: "Beta", status: "done" }];

test("step 0 classifies Hebrew and English status questions", () => {
  assert.equal(classifyQuestion("what is running?").intent, "running");
  assert.equal(classifyQuestion("מה רץ עכשיו").intent, "running");
  assert.equal(classifyQuestion("what is the status of t2").intent, "task");
  assert.equal(classifyQuestion("add a dark mode button").intent, "code");
  assert.equal(classifyQuestion("is X worth adding?").intent, "judgment");
  assert.equal(classifyQuestion("hello there").intent, "unclear");
});

test("a status answer uses only the rows and names the task", () => {
  const a = answerStatus(classifyQuestion("what is running"), rows)!;
  assert.match(a, /t1: Alpha/);
  assert.doesNotMatch(a, /Beta/);
  assert.match(answerStatus(classifyQuestion("t9?"), rows)!, /not found/);
});

test("the router never picks the GPU during a game or loads one", () => {
  const c = classifyQuestion("hello there");
  assert.equal(planRoute(c, false, { cpuReady: false, gpuLoaded: true, gameRunning: true }).route, "cloud");
  assert.equal(planRoute(c, false, { cpuReady: false, gpuLoaded: true, gameRunning: false }).route, "gpu");
  assert.equal(planRoute(c, false, { cpuReady: true, gpuLoaded: true, gameRunning: false }).route, "cpu");
});

test("POST /api/ask answers a status question with no model", async () => {
  const app = Fastify();
  await askRouterRoutes(app, { state: async () => ({ tasks: rows }) } as unknown as TaskInbox);
  const r = await app.inject({ method: "POST", url: "/api/ask", payload: { q: "מה רץ?" } });
  const j = r.json() as { route: string; model: boolean; answer: string };
  assert.equal(j.route, "rules");
  assert.equal(j.model, false);
  assert.match(j.answer, /t1/);
  const s = (await app.inject({ method: "POST", url: "/api/ask", payload: { q: "what is running", stronger: true } })).json() as { route: string };
  assert.equal(s.route, "cloud");
  assert.equal(((await app.inject({ method: "GET", url: "/api/ask/log" })).json() as { entries: unknown[] }).entries.length, 2);
});
