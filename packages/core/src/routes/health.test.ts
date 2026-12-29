import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { noteSlowRoute, resetSlowRoutes } from "../perf-monitor.js";
import { healthRoutes, runningNow } from "./health.js";

test("running now: moving downloads, running tasks' titles (5 at most, trimmed) and self-work", async () => {
  const s = {
    downloads: { list: () => [{ status: "downloading" }, { status: "verifying" }, { status: "paused" }, { status: "done" }] },
    taskInbox: { list: async () => [...Array.from({ length: 7 }, (_, i) => ({ status: "running", title: `Task ${i} ${"x".repeat(100)}` })), { status: "waiting", title: "Not yet" }] },
    selfWork: { current: { status: "running" } },
  } as unknown as Pick<KesherServices, "downloads" | "taskInbox" | "selfWork">;
  const r = await runningNow(s);
  assert.equal(r.downloads, 2);
  assert.equal(r.tasks.length, 5);
  assert.ok(r.tasks.every((t) => t.length <= 80 && t.startsWith("Task ")));
  assert.equal(r.selfWork, true);
  const none = await runningNow({ downloads: { list: () => [] } } as unknown as Pick<KesherServices, "downloads" | "taskInbox" | "selfWork">);
  assert.deepEqual(none, { downloads: 0, tasks: [], selfWork: false });
});

test("GET /api/slow-routes answers the counted slow routes as JSON", async () => {
  resetSlowRoutes();
  noteSlowRoute("GET", "/api/x/:id", 1500, 1000);
  noteSlowRoute("GET", "/api/x/:id", 2400, 2000);
  noteSlowRoute("POST", "/api/y", 1200, 3000);
  const app = Fastify();
  // healthRoutes only needs the services its timers and routes touch; the route under test reads the shared counts.
  const s = {
    paths: { root: ".kesher-tmp/health-test" },
    guard: { status: () => ({}) },
    faults: { add: () => undefined },
    notifier: { send: async () => undefined },
    config: { kesherd: {} },
    engine: { status: () => ({}) },
    conversations: { endHosting: async () => undefined },
    gameSignal: {},
  } as unknown as KesherServices;
  await healthRoutes(app, s);
  const res = await app.inject({ url: "/api/slow-routes" });
  assert.equal(res.statusCode, 200);
  const rows = res.json() as { method: string; route: string; count: number; worstMs: number; lastMs: number; lastAt: number }[];
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { method: "GET", route: "/api/x/:id", count: 2, worstMs: 2400, lastMs: 2400, lastAt: 2000 });
  assert.deepEqual(rows[1], { method: "POST", route: "/api/y", count: 1, worstMs: 1200, lastMs: 1200, lastAt: 3000 });
  await app.close();
  resetSlowRoutes();
});
