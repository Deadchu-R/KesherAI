import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createKesherServer } from "./index.js";

test("/api/kesherd says a background kesherd runs, and stop-background tells the app's to stop", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-bg-"));
  let running = true;
  const server = await createKesherServer({
    dataDir,
    autodetect: false,
    pluginRoots: [],
    kesherd: { target: () => undefined, background: async () => running, stopBackground: async () => ((running = false), true) },
  });
  try {
    const get = async () => (await server.app.inject({ method: "GET", url: "/api/kesherd" })).json() as { background?: boolean };
    assert.equal((await get()).background, true);
    server.services.config.kesherd.owners = { connectors: "kesherd" };
    assert.deepEqual((await server.app.inject({ method: "POST", url: "/api/kesherd/stop-background" })).json(), { stopped: true });
    // A Stop turns the connectors switch off, so no sign-in is handed over again until the owner turns it on.
    assert.equal(server.services.config.kesherd.owners.connectors, "app");
    assert.equal("background" in (await get()), false);
  } finally {
    await server.app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
