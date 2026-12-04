import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "../server.js";

test("Settings › Agents: hiding old tool results is off by default and the switch is saved", async () => {
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-helpers-")), autodetect: false, pluginRoots: [] });
  try {
    const read = async () => ((await server.app.inject({ method: "GET", url: "/api/helpers/settings" })).json() as { settings: { observationMasking: boolean } }).settings.observationMasking;
    assert.equal(await read(), false);
    const put = await server.app.inject({ method: "PUT", url: "/api/helpers/settings", payload: { observationMasking: true } });
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(await read(), true);
    assert.equal(server.services.config.observationMasking, true);
    // A non-boolean value is ignored, not stored.
    await server.app.inject({ method: "PUT", url: "/api/helpers/settings", payload: { observationMasking: "yes" } });
    assert.equal(await read(), true);
    await server.app.inject({ method: "PUT", url: "/api/helpers/settings", payload: { observationMasking: false } });
    assert.equal(await read(), false);
  } finally {
    await server.close();
  }
});
