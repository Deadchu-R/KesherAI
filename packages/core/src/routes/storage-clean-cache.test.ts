import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "../server.js";

/**
 * The clean-up measurement (NS3): the first GET measures, the second answers at once from the cache with its
 * time, and a clean forgets it, so the next GET measures again instead of showing old sizes.
 */
test("clean measurement: cached with its time, forgotten after a clean", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-clean-cache-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  const app = server.app;
  try {
    const first = await app.inject({ url: "/api/storage/clean" });
    assert.equal(first.statusCode, 200, first.body);
    const firstBody = first.json() as { spots: Array<{ id: string; bytes: number }>; at: string };
    assert.ok(Array.isArray(firstBody.spots) && firstBody.spots.length > 0, first.body);
    assert.ok(firstBody.at, "the first measurement carries its time");
    assert.ok(!Number.isNaN(Date.parse(firstBody.at)), firstBody.at);

    // The second GET answers from the cache: same time, same spots, no new measurement.
    const second = await app.inject({ url: "/api/storage/clean" });
    assert.equal(second.statusCode, 200, second.body);
    const secondBody = second.json() as { spots: Array<{ id: string; bytes: number }>; at: string };
    assert.equal(secondBody.at, firstBody.at);
    assert.deepEqual(secondBody.spots, firstBody.spots);

    // A clean forgets the measurement: the next GET measures again (a new time, and the cleaned places are gone).
    const cleaned = firstBody.spots.filter((x) => x.bytes > 0 && !("closeFirst" in x));
    if (cleaned.length) {
      const clean = await app.inject({ method: "POST", url: "/api/storage/clean", payload: { ids: cleaned.map((x) => x.id) } });
      assert.equal(clean.statusCode, 200, clean.body);
    }
    const third = await app.inject({ url: "/api/storage/clean" });
    assert.equal(third.statusCode, 200, third.body);
    const thirdBody = third.json() as { spots: Array<{ id: string; bytes: number }>; at: string };
    assert.notEqual(thirdBody.at, firstBody.at, "after a clean the measurement is taken again");
    assert.ok(thirdBody.spots.every((x) => x.bytes >= 0));
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
});
