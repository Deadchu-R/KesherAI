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

import { contextFor, promptFor, taskFromQuestion, vetAnswer } from "./question-router.js";

const many = Array.from({ length: 40 }, (_, i) => ({ id: `t${i + 1}`, title: `Item ${i + 1}`, status: i < 20 ? "done" : "running" }));

test("a model route gets few rows, never the whole inbox", () => {
  const ctx = contextFor(classifyQuestion("hello there"), "hello there", many);
  assert.ok(ctx.ids.length <= 15);
  assert.ok(!ctx.text.includes("t1 |"));
  assert.deepEqual(contextFor(classifyQuestion("about t3"), "about t3", many).ids, ["t3"]);
  assert.match(promptFor("q", ctx.text).system, /NOT_IN_DATA/);
});

test("an invented task id or an empty answer is rejected", () => {
  assert.equal(vetAnswer("t21 is running", ["t21"]), "t21 is running");
  assert.equal(vetAnswer("t99 is stuck", ["t21"]), undefined);
  assert.equal(vetAnswer("NOT_IN_DATA", ["t21"]), undefined);
  assert.equal(vetAnswer("  ", ["t21"]), undefined);
});

test("a code change or a decision becomes an inbox task", () => {
  assert.equal(classifyQuestion("תחליט אם למזג").intent, "decision");
  assert.equal(planRoute(classifyQuestion("please approve it"), false, { cpuReady: true, gpuLoaded: false, gameRunning: false }).route, "task");
  assert.equal(taskFromQuestion("x".repeat(200)).title.length, 78);
});

function inboxOf(added: string[] = []) {
  return { state: async () => ({ tasks: many }), add: async (t: { title: string }) => (added.push(t.title), { id: "t41" }) } as unknown as TaskInbox;
}

test("unclear goes to the CPU model; a miss moves on; no guessing; the GPU is skipped during a game", async () => {
  const calls: string[] = [];
  const app = Fastify();
  await askRouterRoutes(app, inboxOf(), {
    env: () => ({ cpuReady: true, gpuLoaded: true, gameRunning: true }),
    cpu: async () => (calls.push("cpu"), "NOT_IN_DATA"),
    gpu: async () => (calls.push("gpu"), "t21 is running"),
    cloud: async () => (calls.push("cloud"), "t22 is running"),
  });
  const j = (await app.inject({ method: "POST", url: "/api/ask", payload: { q: "hello there" } })).json() as { route: string; answer: string; canAskStronger: boolean };
  assert.deepEqual(calls, ["cpu", "cloud"]);
  assert.equal(j.route, "cloud");
  assert.equal(j.canAskStronger, false);
});

test("a CPU answer that invents a task is not shown", async () => {
  const app = Fastify();
  await askRouterRoutes(app, inboxOf(), { env: () => ({ cpuReady: true, gpuLoaded: false, gameRunning: false }), cpu: async () => "t999 failed" });
  const j = (await app.inject({ method: "POST", url: "/api/ask", payload: { q: "hello there" } })).json() as { answer: string; canAskStronger: boolean };
  assert.doesNotMatch(j.answer, /t999/);
  assert.equal(j.canAskStronger, true);
});

test("a code change creates a task and a quota question uses the quota data", async () => {
  const added: string[] = [];
  const app = Fastify();
  await askRouterRoutes(app, inboxOf(added), { quotas: async () => "Claude: 40% left" });
  const t = (await app.inject({ method: "POST", url: "/api/ask", payload: { q: "add a dark mode button" } })).json() as { route: string; taskId: string };
  assert.equal(t.route, "task");
  assert.equal(t.taskId, "t41");
  assert.equal(added.length, 1);
  const q = (await app.inject({ method: "POST", url: "/api/ask", payload: { q: "how much quota is left?" } })).json() as { route: string; answer: string };
  assert.equal(q.route, "rules");
  assert.match(q.answer, /40%/);
});

test("the cloud answer carries the model and the phone route's reason; the stronger button is passed on", async () => {
  const seen: Array<boolean | undefined> = [];
  const app = Fastify();
  await askRouterRoutes(app, inboxOf(), {
    env: () => ({ cpuReady: false, gpuLoaded: false, gameRunning: false }),
    cloud: async (_s, _u, _sig, stronger) => (seen.push(stronger), { text: "t21 is running", model: "freecloud/auto (provider; quota out: claude)" }),
  });
  const j = (await app.inject({ method: "POST", url: "/api/ask", payload: { q: "hello there" } })).json() as { answeredBy?: string };
  assert.equal(j.answeredBy, "freecloud/auto (provider; quota out: claude)");
  await app.inject({ method: "POST", url: "/api/ask", payload: { q: "hello there", stronger: true } });
  assert.deepEqual(seen, [false, true]);
});
