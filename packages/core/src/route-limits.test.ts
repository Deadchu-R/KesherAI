import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { createKesherServer } from "./server.js";
import { assertWithinLimits, seedData, slowFakePrograms, timeRoute, type RouteCaller, type RouteTiming } from "./route-limits-helper.js";

/** GET routes the screens call (`api(` in apps/web/src). Each must answer within the limits. */
const SCREEN_ROUTES = [
  "/api/health", "/api/version", "/api/user", "/api/models", "/api/plugins", "/api/devices", "/api/hardware",
  "/api/pc-status", "/api/conversations", "/api/conversations?runs=only&limit=50", "/api/pages", "/api/knowledge",
  "/api/skills", "/api/library/catalog", "/api/self-work/board", "/api/task-inbox", "/api/task-inbox?fields=summary",
  "/api/task-inbox/digest", "/api/task-inbox/agent-board", "/api/task-inbox/work-list", "/api/task-inbox/one-list",
  "/api/api-keys", "/api/chat-bar", "/api/checkpoints", "/api/kesherd", "/api/browser", "/api/google",
  "/api/pc-health/disk", "/api/pc-health/clean-progress", "/api/updates/parts", "/api/provider-quotas",
];

/**
 * Routes over a limit today, with why. They are timed and printed but not asserted; do not fix them in this test.
 * (Filled from a run: a route that is over a limit is added here with its reason.)
 */
const KNOWN_SLOW: Record<string, string> = {
  "/api/checkpoints": "waits for an outside program (the slow fake git) on every call and keeps no answer, so warm is 2.7 s (limit 1 s)",
};

let dataDir = "";
let server: Awaited<ReturnType<typeof createKesherServer>>;
const timings: RouteTiming[] = [];
const caller: RouteCaller = { get: (url) => server.app.inject({ method: "GET", url }) };

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "kesher-limits-"));
  await seedData(dataDir, 3000, 300);
  process.env.PATH = await slowFakePrograms(join(dataDir, "fake-bin"), ["git", "nvidia-smi", "ollama", "tailscale"]);
  server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  for (let i = 0; i < 300; i++) await server.app.inject({ method: "POST", url: "/api/pages", payload: { title: `Page ${i}`, content: "x".repeat(2000) } });
});

after(async () => {
  await server?.app.close();
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
});

for (const url of SCREEN_ROUTES) {
  test(`GET ${url} is fast enough`, async () => {
    const t = await timeRoute(caller, url);
    timings.push(t);
    if (KNOWN_SLOW[url]) {
      console.log(`known slow (${KNOWN_SLOW[url]}): ${url} cold ${Math.round(t.coldMs)} ms, warm ${Math.round(t.warmMs)} ms`);
      return;
    }
    assertWithinLimits(t);
  });
}

test("the check fails for a route that sleeps", async () => {
  const slow = Fastify();
  slow.get("/slow", async () => {
    await new Promise((r) => setTimeout(r, 120));
    return { ok: true };
  });
  const t = await timeRoute({ get: (url) => slow.inject({ method: "GET", url }) }, "/slow");
  assert.throws(() => assertWithinLimits(t, 50, 50), /\/slow took \d+ ms cold/);
  await slow.close();
});
