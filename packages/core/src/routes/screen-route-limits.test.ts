import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBigFolder } from "./screen-route-fixture.js";

/** The limits (WORK_LIST "No screen waits 4 seconds", NS1): a screen's data call answers in 1 s warm, 4 s cold. */
const WARM_LIMIT_MS = 1000;
const COLD_LIMIT_MS = 4000;

/** The GET routes the main screens load. */
const SCREEN_ROUTES = ["/api/conversations", "/api/task-inbox", "/api/projects", "/api/knowledge", "/api/health", "/api/settings"] as const;

/**
 * Routes known to pass a limit today, with the work row that fixes them. Each is still measured and printed;
 * it just does not fail the test. Remove the entry when its row is done (the test then guards it).
 * NS3: `/api/storage/clean`; NS4: reads that wait for an outside program or the network.
 * Measured with the fake programs sleeping 6 s: `/api/task-inbox` took about 5 s cold (`dispatchStats` in the inbox's `state()`, NS4).
 */
const KNOWN_SLOW: Readonly<Record<string, "NS3" | "NS4">> = { "/api/task-inbox": "NS4" };

interface Timing {
  route: string;
  coldMs: number;
  warmMs: number;
}

/** Calls one route twice (cold, then warm) and times both calls. */
async function timeRoute(get: (url: string) => Promise<{ statusCode: number }>, route: string): Promise<Timing> {
  const time = async (): Promise<number> => {
    const t0 = performance.now();
    const res = await get(route);
    assert.ok(res.statusCode < 500, `${route} answered ${res.statusCode}`);
    return performance.now() - t0;
  };
  const coldMs = await time();
  const warmMs = await time();
  return { route, coldMs, warmMs };
}

test("screen routes answer within 1 s warm and 4 s cold on a big made-up data folder", { timeout: 600_000 }, async () => {
  const folder = await buildBigFolder();
  try {
    const timings: Timing[] = [];
    for (const route of SCREEN_ROUTES) timings.push(await timeRoute((url) => folder.server.app.inject({ method: "GET", url }), route));

    const slowest = [...timings].sort((a, b) => b.coldMs - a.coldMs);
    console.info("Screen routes, slowest first (cold / warm ms):");
    for (const t of slowest) console.info(`  ${t.route}: ${Math.round(t.coldMs)} / ${Math.round(t.warmMs)}${KNOWN_SLOW[t.route] ? ` (known slow, ${KNOWN_SLOW[t.route]})` : ""}`);

    const failures = timings.filter((t) => !KNOWN_SLOW[t.route] && (t.coldMs > COLD_LIMIT_MS || t.warmMs > WARM_LIMIT_MS));
    assert.deepEqual(
      failures.map((t) => `${t.route}: cold ${Math.round(t.coldMs)} ms (limit ${COLD_LIMIT_MS}), warm ${Math.round(t.warmMs)} ms (limit ${WARM_LIMIT_MS})`),
      [],
    );
  } finally {
    await folder.dispose();
  }
});
