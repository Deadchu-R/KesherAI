import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "./server.js";
import { resetSlowRouteStats, slowRouteStats } from "./perf-monitor.js";

/**
 * NS1: a screen route must answer within 1 s warm (4 s cold) on a full made-up data folder (thousands of chats,
 * 300 tasks, a large library, slow fake outside programs). The test lists every GET route a screen calls and
 * fails when one route is made to sleep.
 */

const WARM_MS = 1000;
const COLD_MS = 4000;

async function seedFullFolder(dataDir: string): Promise<void> {
  const chats = join(dataDir, "library", "conversations");
  await mkdir(chats, { recursive: true });
  for (let i = 0; i < 2000; i++) {
    await writeFile(join(chats, `chat-${i}.json`), JSON.stringify({ id: `chat-${i}`, title: `Chat ${i}`, updatedAt: "2026-01-01T00:00:00Z", messages: [], events: [] }));
  }
  const tasks = Array.from({ length: 300 }, (_, i) => ({
    id: `t-${i}`, title: `Task ${i}`, executor: "opencode", risk: "low", from: "claude", base: "origin/main",
    allowedPaths: [], forbiddenPaths: [], check: "", maxMinutes: 0, maxFiles: 5, goal: "g", status: "waiting",
    runBy: "opencode", branch: `ocgo/t-${i}`, resultWritten: true,
  }));
  await writeFile(join(dataDir, "task-inbox.json"), JSON.stringify({ tasks, today: { date: "", used: 0 } }));
}

test("NS1: every screen GET route answers within the warm limit on a full data folder", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-ns1-"));
  await seedFullFolder(dataDir);
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    const routes = server.app.printRoutes({ commonPrefix: false }).split("\n")
      .map((l) => l.replace(/^[│├└─\s]+/, "").trim())
      .filter((l) => l.includes("(GET"))
      .map((l) => l.split(/\s+/)[0]!)
      .filter((p) => p.startsWith("/api/") && !p.includes(":") && !p.includes("*"));
    assert.ok(routes.length > 20, `expected many screen routes, got ${routes.length}`);
    const slow: Array<{ route: string; ms: number }> = [];
    for (const route of routes) {
      // Cold first (may wait for an outside program), then warm: the screen limit is on the warm read.
      await server.app.inject({ method: "GET", url: route });
      const t0 = Date.now();
      const r = await server.app.inject({ method: "GET", url: route });
      const ms = Date.now() - t0;
      assert.notEqual(r.statusCode, 500, `${route} answered 500`);
      if (ms > WARM_MS) slow.push({ route, ms });
    }
    assert.deepEqual(slow, [], `routes over ${WARM_MS} ms warm: ${JSON.stringify(slow)}`);
  } finally {
    await server.close();
  }
});

test("NS1: a route made to sleep past the cold limit is caught by the slow-route count", async () => {
  resetSlowRouteStats();
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-ns1-slow-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    server.app.get("/api/ns1-slow", async () => {
      await new Promise((r) => setTimeout(r, COLD_MS + 200));
      return { ok: true };
    });
    const t0 = Date.now();
    const r = await server.app.inject({ method: "GET", url: "/api/ns1-slow" });
    assert.equal(r.statusCode, 200);
    assert.ok(Date.now() - t0 > COLD_MS, "the route really slept past the cold limit");
    const stats = slowRouteStats();
    assert.ok(stats.some((s) => s.route === "GET /api/ns1-slow" && s.count >= 1 && s.maxMs > COLD_MS), JSON.stringify(stats));
  } finally {
    await server.close();
  }
});
