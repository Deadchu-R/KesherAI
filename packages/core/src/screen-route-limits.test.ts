import { test } from "node:test";
import assert from "node:assert/strict";
import { createKesherServer } from "./server.js";
import { makeBigDataFolder, makeFakePrograms, withFakePrograms } from "./test-fixtures/big-data-folder.js";

/**
 * NS1: no screen waits 4 seconds. On a full made-up data folder (thousands of chats, 300 inbox tasks, many projects,
 * slow fake outside programs that only sleep) every route the main screens read must answer within 4 s the first
 * time (cold) and within 1 s the second time (warm). The measured times are printed. Slow on purpose; skip it on
 * slow CI with `KESHER_SKIP_SCREEN_LIMITS=1`.
 */
const WARM_MS = 1000;
const COLD_MS = 4000;

const ROUTES = [
  "/api/health",
  "/api/conversations",
  "/api/conversations?runs=1",
  "/api/projects",
  "/api/task-inbox?fields=summary",
  "/api/inbox",
  "/api/inbox/waits",
  "/api/pc-health",
];

test("NS1 screen route limits on a full made-up data folder", { skip: process.env.KESHER_SKIP_SCREEN_LIMITS === "1", timeout: 300_000 }, async () => {
  const dataDir = await makeBigDataFolder();
  const bin = await makeFakePrograms();
  await withFakePrograms(bin, async () => {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
    const over: string[] = [];
    try {
      for (const url of ROUTES) {
        const time = async () => {
          const t0 = performance.now();
          const res = await server.app.inject({ method: "GET", url });
          return { ms: Math.round(performance.now() - t0), code: res.statusCode, bytes: res.body.length };
        };
        const cold = await time();
        const warm = await time();
        console.log(`NS1 ${url}: cold ${cold.ms} ms, warm ${warm.ms} ms (status ${cold.code}/${warm.code}, ${cold.bytes} bytes)`);
        if (cold.code >= 500 || warm.code >= 500) over.push(`${url}: status ${cold.code}/${warm.code}`);
        if (cold.ms > COLD_MS) over.push(`${url}: cold ${cold.ms} ms > ${COLD_MS}`);
        if (warm.ms > WARM_MS) over.push(`${url}: warm ${warm.ms} ms > ${WARM_MS}`);
      }
    } finally {
      await server.close();
    }
    assert.deepEqual(over, [], `routes over the limit:\n${over.join("\n")}`);
  });
});
