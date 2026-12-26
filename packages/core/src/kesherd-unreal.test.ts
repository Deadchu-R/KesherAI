import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askKesherdUnrealPages, isKesherdUnrealEnqueued } from "./kesherd-unreal.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { UnrealBridge } from "./unreal-bridge.js";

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

test("a 200 answer is parsed and the request names the op, the path and the data folder", async () => {
  const seen: { url?: string; body?: string; data?: string } = {};
  const r = await askKesherdUnrealPages("undo", { path: "/Game/A.A" }, "/data", options(200, '{"done":true}', seen));
  assert.deepEqual(r, { value: { done: true } });
  assert.match(seen.url ?? "", /\/v1\/unreal-pages$/);
  assert.deepEqual(JSON.parse(seen.body ?? ""), { op: "undo", path: "/Game/A.A" });
  assert.equal(seen.data, encodeURIComponent("/data"));
});

test("a 409 throws the same text; off or declined answers undefined", async () => {
  await assert.rejects(askKesherdUnrealPages("enqueue", { path: "x" }, "/d", options(409, '{"error":"Open the project in Unreal once"}')), /Open the project in Unreal once/);
  assert.equal(await askKesherdUnrealPages("redo", { path: "x" }, "/d", undefined), undefined);
  assert.equal(await askKesherdUnrealPages("redo", { path: "x" }, "/d", options(503, '{"error":"no"}')), undefined);
  assert.ok(isKesherdUnrealEnqueued({ queued: true, results: [{ ok: true }], failed: 0 }));
  assert.ok(!isKesherdUnrealEnqueued({ queued: true, results: [1], failed: 0 }));
});

test("the bridge asks kesherd when it is on, and does it itself when it is off", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-up-"));
  try {
    const seen: { body?: string } = {};
    const bridge = new UnrealBridge(join(root, "unreal"));
    bridge.kesherd = () => options(200, '{"done":true}', seen);
    assert.equal(await bridge.undoQueued("/Game/A.A"), true);
    assert.deepEqual(JSON.parse(seen.body ?? ""), { op: "undo", path: "/Game/A.A" });
    bridge.kesherd = () => options(200, '{"queued":true,"results":[{"ok":true}],"failed":0}', seen);
    assert.deepEqual(await bridge.enqueueEdit("/Game/A.A", "EventGraph", []), { queued: true, results: [{ ok: true }], failed: 0 });
    bridge.kesherd = () => undefined;
    assert.equal(await bridge.undoQueued("/Game/A.A"), false);
    await assert.rejects(bridge.enqueueEdit("/Game/A.A", "EventGraph", []), /Open the project in Unreal once/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
