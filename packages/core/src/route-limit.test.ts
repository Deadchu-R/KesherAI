import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "./server.js";
import { writePerfData, writeSlowPrograms } from "./test-fixtures/perf-data.js";
import { COLD_ROUTE_MS, WARM_ROUTE_MS, overLimit, type RouteTiming } from "./perf-monitor.js";

/** The routes the web app reads at first paint. */
const SCREEN_ROUTES = [
  "/api/conversations",
  "/api/task-inbox?fields=summary&limit=50",
  "/api/libraries",
  "/api/settings",
  "/api/health",
];

/**
 * Routes known to pass a limit today (listed in docs/WORK_LIST.md, row NS1). They are still measured and printed;
 * they only do not fail the test until the part that fixes them removes them from here.
 */
const KNOWN_SLOW: string[] = [];

test("no screen route passes its limit (1 s warm, 4 s cold) on a full made-up data folder", { timeout: 240_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-route-limit-"));
  const oldPath = process.env.PATH;
  try {
    await writePerfData(join(root, "data"));
    process.env.PATH = await writeSlowPrograms(join(root, "bin"), 1500);
    const server = await createKesherServer({ dataDir: join(root, "data"), autodetect: false, pluginRoots: [] });
    try {
      const timings: RouteTiming[] = [];
      for (const phase of ["cold", "warm"] as const) {
        for (const url of SCREEN_ROUTES) {
          const t0 = performance.now();
          const res = await server.app.inject({ method: "GET", url });
          timings.push({ route: url.split("?")[0]!, phase, ms: Math.round(performance.now() - t0), status: res.statusCode });
        }
      }
      console.info(timings.map((t) => `${t.phase} ${t.route} ${t.ms} ms (${t.status})`).join("\n"));
      const fails = overLimit(timings).filter((t) => !KNOWN_SLOW.includes(t.route));
      assert.deepEqual(fails, [], `Routes over the limit:\n${fails.map((t) => `${t.route} ${t.phase} ${t.ms} ms`).join("\n")}`);
    } finally {
      await server.close();
    }
  } finally {
    if (oldPath !== undefined) process.env.PATH = oldPath;
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});
