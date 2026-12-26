import assert from "node:assert/strict";
import { test } from "node:test";
import { askKesherdUnityFast, isCheckedScripts, isPlannedProject } from "./kesherd-unity-fast.js";
import type { KesherdPortOptions } from "./kesherd-port.js";

const options = (status: number, body: string, seen: { url?: string; body?: string } = {}): KesherdPortOptions => ({
  enabled: true,
  target: { url: "http://127.0.0.1:1", token: "t" },
  fetch: (async (url: URL, init: RequestInit) => {
    seen.url = String(url);
    seen.body = String(init.body);
    return new Response(body, { status });
  }) as unknown as typeof fetch,
});

test("a 200 answer is parsed and the request names the op", async () => {
  const seen: { url?: string; body?: string } = {};
  const r = await askKesherdUnityFast("scene-actions", { list: [] }, "/data", options(200, "[]", seen));
  assert.deepEqual(r, { value: [] });
  assert.match(seen.url ?? "", /\/v1\/unity-fast$/);
  assert.deepEqual(JSON.parse(seen.body ?? ""), { op: "scene-actions", list: [] });
});

test("a 409 throws its text; off, declined, 503 or an odd body answers undefined", async () => {
  await assert.rejects(askKesherdUnityFast("new-project", { name: "!" }, "/d", options(409, '{"error":"Use a name"}')), /Use a name/);
  assert.equal(await askKesherdUnityFast("scripts", {}, "/d", undefined), undefined);
  assert.equal(await askKesherdUnityFast("scripts", {}, "/d", options(503, '{"error":"no"}')), undefined);
  assert.equal(await askKesherdUnityFast("scripts", {}, "/d", options(200, "not json")), undefined);
  assert.equal(await askKesherdUnityFast("scripts", {}, "/d", options(409, '{"nope":1}')), undefined);
});

test("odd shapes are not taken", () => {
  assert.ok(isPlannedProject({ path: "/p", exe: "/u", args: ["a"], version: "1", template: "t" }));
  assert.ok(!isPlannedProject({ path: "/p", exe: "/u", args: [1], version: "1", template: "t" }));
  assert.ok(!isPlannedProject(null));
  assert.ok(isCheckedScripts([{ abs: "/a", rel: "Assets/a.cs" }], 1));
  assert.ok(!isCheckedScripts([], 1));
  assert.ok(!isCheckedScripts([{ abs: 1, rel: "x" }], 1));
});
