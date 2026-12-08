import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "./server.js";

test("cluster routes: status lists this computer; the split helper refuses while sharing is off", async () => {
  const s = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-clu-")), autodetect: false, pluginRoots: [] });
  try {
    const st = await s.app.inject({ method: "GET", url: "/api/cluster/status" });
    assert.equal(st.statusCode, 200);
    assert.equal(st.json().rows[0].state, "self");
    assert.deepEqual((await s.app.inject({ method: "GET", url: "/api/cluster/rpc" })).json(), { running: false });
    const start = await s.app.inject({ method: "POST", url: "/api/cluster/rpc/start", payload: {} });
    assert.equal(start.statusCode, 403);
    assert.equal(start.json().error, "sharing-off");
    assert.deepEqual((await s.app.inject({ method: "POST", url: "/api/cluster/rpc/stop" })).json(), { running: false });
  } finally {
    await s.app.close();
  }
});
