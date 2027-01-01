import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { noteSlowRoute, resetSlowRouteCounts } from "../perf-monitor.js";
import { registerSlowRoutes } from "./health.js";

test("GET /api/pc-health/slow-routes answers the counts, slowest first", async () => {
  resetSlowRouteCounts();
  noteSlowRoute("GET", "/api/a/:id", 1500, 1);
  noteSlowRoute("POST", "/api/b", 4000, 2);
  const app = Fastify();
  registerSlowRoutes(app);
  const res = await app.inject({ method: "GET", url: "/api/pc-health/slow-routes" });
  await app.close();
  const body = res.json() as { routes: { route: string }[] };
  assert.deepEqual(body.routes.map((r) => r.route), ["POST /api/b", "GET /api/a/:id"]);
  resetSlowRouteCounts();
});
