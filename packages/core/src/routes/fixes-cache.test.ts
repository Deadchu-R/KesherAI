import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "../server.js";

/**
 * GC-8 (NS4): the safe-fixes list is built once and kept, so the Health page answers at once; a fix forgets it.
 * The model is old and unused, so the list offers it; after the fix runs, the next list no longer has it.
 */
test("fixes list: kept between GETs, forgotten after a fix runs", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-fixes-cache-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    const models = join(dataDir, "models");
    const model = join(models, "old", "old.gguf");
    await mkdir(join(models, "old"), { recursive: true });
    // fixActions only offers models over 50 MB, unused for 30 days: a sparse file, not 50 MB of real data.
    await writeFile(model, "");
    await truncate(model, 60 * 1024 ** 2);
    const longAgo = (Date.now() - 60 * 86_400_000) / 1000;
    await utimes(model, longAgo, longAgo);

    const list = async () => (await server.app.inject({ url: "/api/pc-health/fixes" })).json<{ actions: Array<{ id: string }> }>().actions;
    const first = await list();
    const id = first.find((a) => a.id.startsWith("model:"))?.id;
    assert.ok(id, `no model action in ${JSON.stringify(first)}`);

    // Second GET answers from the kept list: the model is still there (nothing rebuilt it away).
    assert.ok((await list()).some((a) => a.id === id));

    const fixed = await server.app.inject({ method: "POST", url: "/api/pc-health/fix", payload: { ids: [id] } });
    assert.equal(fixed.statusCode, 200, fixed.body);
    assert.deepEqual(fixed.json<{ done: string[] }>().done, [id]);

    // The fix ran, so the list was forgotten: the next GET builds a new one, without the removed model.
    assert.ok(!(await list()).some((a) => a.id === id));
  } finally {
    await server.close();
  }
});
