import assert from "node:assert/strict";
import { test } from "node:test";
import { askKesherdUnityGraphs, askKesherdUnityRead,isKesherdEnqueued, isKesherdOfflineGraph, isKesherdSavedCheck } from "./kesherd-unity.js";
import type { KesherdPortOptions } from "./kesherd-port.js";

const options = (status: number, body: string, seen: { url?: string; body?: string; data?: string } = {}): KesherdPortOptions => ({
  enabled: true,
  target: { url: "http://127.0.0.1:1", token: "t" },
  fetch: (async (url: URL, init: RequestInit) => {
    seen.url = String(url);
    seen.body = String(init.body);
    seen.data = (init.headers as Record<string, string>)["x-kesher-data"];
    return new Response(body, { status });
  }) as unknown as typeof fetch,
});

test("a 200 answer is parsed and the request names the op, the folder and the data folder", async () => {
  const seen: { url?: string; body?: string; data?: string } = {};
  const r = await askKesherdUnityGraphs("check", { folder: "/p", path: "Assets/A.asset" }, "/data", options(200, '{"editor":false,"same":true,"pending":0}', seen));
  assert.deepEqual(r, { value: { editor: false, same: true, pending: 0 } });
  assert.match(seen.url ?? "", /\/v1\/unity-graphs$/);
  assert.deepEqual(JSON.parse(seen.body ?? ""), { op: "check", folder: "/p", path: "Assets/A.asset" });
  assert.equal(seen.data, encodeURIComponent("/data"));
});

test("null means no copy; a 409 throws the same text; off or declined answers undefined", async () => {
  assert.deepEqual(await askKesherdUnityGraphs("graph", { folder: "/p", path: "x" }, "/d", options(200, "null")), { value: null });
  await assert.rejects(askKesherdUnityGraphs("enqueue", { folder: "/p" }, "/d", options(409, '{"error":"Open this graph once"}')), /Open this graph once/);
  assert.equal(await askKesherdUnityGraphs("queue", { folder: "/p" }, "/d", undefined), undefined);
  assert.equal(await askKesherdUnityGraphs("queue", { folder: "/p" }, "/d", options(503, '{"error":"no"}')), undefined);
});

test("the read tools: the output comes back, a 409 throws the text, off or declined answers undefined", async () => {
  const seen: { url?: string; body?: string } = {};
  assert.equal(await askKesherdUnityRead("read_script", "/p", { path: "Assets/A.cs" }, "/d", options(200, '{"output":"class A {}"}', seen)), "class A {}");
  assert.match(seen.url ?? "", /\/v1\/unity-read$/);
  assert.deepEqual(JSON.parse(seen.body ?? ""), { tool: "read_script", project: "/p", input: { path: "Assets/A.cs" } });
  await assert.rejects(askKesherdUnityRead("read_script", "/p", { path: "../x" }, "/d", options(409, '{"error":"Give a path inside the Unity project"}')), /inside the Unity project/);
  assert.equal(await askKesherdUnityRead("vfx_read", "/p", {}, "/d", undefined), undefined);
  assert.equal(await askKesherdUnityRead("vfx_read", "/p", {}, "/d", options(503, '{"error":"no"}')), undefined);
  assert.equal(await askKesherdUnityRead("vfx_read", "/p", {}, "/d", options(200, "not json")), undefined);
});

test("odd shapes are not taken", () => {
  assert.ok(isKesherdOfflineGraph({ graph: {}, offline: true, savedAt: "t", cached: true, pending: 2 }));
  assert.ok(!isKesherdOfflineGraph({ graph: {}, offline: false, savedAt: "t", cached: true }));
  assert.ok(isKesherdSavedCheck({ editor: false, same: false, stale: true, savedAt: "t", pending: 1 }));
  assert.ok(!isKesherdSavedCheck({ editor: true, same: true, pending: 0 }));
  assert.ok(isKesherdEnqueued({ queued: true, results: [{ ok: true }], failed: 0 }));
  assert.ok(!isKesherdEnqueued({ queued: true, results: [1], failed: 0 }));
});
