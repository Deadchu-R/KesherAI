import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { healthRoutes, runningNow } from "./health.js";
import { noteSlowRoute, resetSlowRoutes } from "../perf-monitor.js";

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

test("pc-health: slowRoutes is the top 10 slow-route tally, old fields unchanged", async () => {
  resetSlowRoutes();
  for (let i = 0; i < 12; i++) noteSlowRoute("GET", `/api/r${i}`, 900 + i, 1000 + i);
  noteSlowRoute("GET", "/api/r0", 1500, 2000);
  const app = Fastify();
  // The route only needs the parts it reads: a temp data folder, a fault log, and the services the parts touch.
  const root = await mkdtemp(join(tmpdir(), "kesher-health-"));
  const s = {
    paths: { root },
    faults: { add: () => undefined },
    guard: { status: () => ({}) },
    engine: { status: () => ({ modelPath: null }) },
    notifier: { send: async () => undefined },
    downloads: { list: () => [] },
    taskInbox: { list: async () => [] },
  } as unknown as KesherServices;
  await healthRoutes(app, s);
  const res = await app.inject({ url: "/api/pc-health" });
  assert.equal(res.statusCode, 200);
  const body = res.json() as Record<string, unknown>;
  // Existing fields keep their shape.
  assert.ok("reading" in body && "items" in body && "disk" in body);
  const slow = body.slowRoutes as Array<Record<string, unknown>>;
  assert.ok(Array.isArray(slow), "slowRoutes is an array");
  assert.equal(slow.length, 10, "at most 10 entries");
  assert.equal(slow[0]!.route, "/api/r0", "most frequent first");
  assert.equal(slow[0]!.count, 2);
  assert.equal(slow[0]!.maxMs, 1500);
  assert.equal(slow[0]!.lastMs, 1500);
  assert.ok(slow.every((e) => typeof e.method === "string" && typeof e.route === "string" && typeof e.count === "number" && typeof e.maxMs === "number" && typeof e.lastMs === "number" && typeof e.lastAt === "number"));
  await app.close();
  resetSlowRoutes();
});
