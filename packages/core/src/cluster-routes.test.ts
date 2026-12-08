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

test("cluster routes: a chat's computer choice is saved, validated and used by the status card", async () => {
  const s = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-clu-")), autodetect: false, pluginRoots: [] });
  try {
    await s.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const made = await s.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } });
    const id = made.json().id as string;
    const bad = await s.app.inject({ method: "PATCH", url: `/api/conversations/${id}`, payload: { runOn: "auto" } });
    assert.equal(bad.statusCode, 400);
    const set = await s.app.inject({ method: "PATCH", url: `/api/conversations/${id}`, payload: { runOn: "device-abcdef12" } });
    assert.equal(set.json().runOn, "device-abcdef12");
    // The pinned computer is not among the known ones: the pin is refused with a reason, nothing runs.
    const st = (await s.app.inject({ method: "GET", url: `/api/cluster/status?conversation=${id}&modelGb=2&heavy=1` })).json();
    assert.equal(st.choice, "device-abcdef12");
    assert.equal(st.refused, "unknown-computer");
    const here = (await s.app.inject({ method: "GET", url: "/api/cluster/status?runOn=here&modelGb=0" })).json();
    assert.equal(here.choice, "here");
    const cleared = await s.app.inject({ method: "PATCH", url: `/api/conversations/${id}`, payload: { runOn: null } });
    assert.equal(cleared.json().runOn, undefined);
  } finally {
    await s.app.close();
  }
});
