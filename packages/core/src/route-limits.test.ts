import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "./server.js";
import { slowRouteLine } from "./perf-monitor.js";
import { rmRetry } from "./test-util.js";
import { buildFakePrograms, buildFullDataFolder } from "./route-limits.fixture.js";

/** The limits (docs/WORK_LIST.md, NS1): the first answer after start, and every later one. */
const COLD_MS = 4000;
const WARM_MS = 1000;

/** The GET routes the screens call on open: chat list, task board, library, health. */
const SCREEN_ROUTES = [
  "/api/health",
  "/api/pc-status",
  "/api/conversations",
  "/api/library/catalog",
  "/api/task-inbox/agent-board",
  "/api/task-inbox/digest",
  "/api/task-inbox/dispatch/stats",
  "/api/task-inbox/work-list",
  "/api/task-inbox/step-rules",
  "/api/task-inbox/research",
  "/api/task-inbox/stuck-stops",
  "/api/task-inbox/one-list",
];

test("no screen route passes its time limit on a full made-up data folder", { timeout: 4 * 60_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-limits-"));
  const oldPath = process.env.PATH;
  t.after(async () => {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    await rmRetry(root);
  });
  const dataDir = join(root, "data");
  await buildFullDataFolder(dataDir);
  // Slow fake outside programs come first on PATH while the server runs.
  process.env.PATH = await buildFakePrograms(join(root, "bin"), 1500);

  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], updateRoot: join(root, "update") });
  t.after(() => server.close());

  const over: string[] = [];
  const statuses: string[] = [];
  for (const [phase, limit] of [["cold", COLD_MS], ["warm", WARM_MS]] as const) {
    for (const url of SCREEN_ROUTES) {
      // The server's own route timer (perf-monitor) is the clock: its line names the route and the time.
      const started = performance.now();
      const res = await server.app.inject({ method: "GET", url });
      const ms = performance.now() - started;
      if (res.statusCode === 404 || res.statusCode >= 500) statuses.push(`${url} answered ${res.statusCode}`);
      const line = slowRouteLine("GET", url, ms, res.statusCode, limit);
      if (line) over.push(`${phase}: ${line} (limit ${limit} ms, over by ${Math.round(ms - limit)} ms)`);
    }
  }
  assert.deepEqual(statuses, [], `routes that did not answer:\n${statuses.join("\n")}`);
  assert.deepEqual(over, [], `routes over their limit:\n${over.join("\n")}`);
});
