import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "../server.js";

test("a closed server writes no disk history: the health timers stop with it", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-health-close-"));
  const file = join(dataDir, "disk-free-history.json");
  // Real time, for the write to land (the mocked timers below do not reach it).
  const settle = (ms: number) => new Promise<void>((r) => realTimeout(r, ms));
  const realTimeout = setTimeout;
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
    await server.close();
    t.mock.timers.tick(5_000); // the first free-space sample's time
    t.mock.timers.reset();
    // flake-scan-ok: absence, nothing to poll for
    await settle(500);
    assert.equal(existsSync(file), false);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
