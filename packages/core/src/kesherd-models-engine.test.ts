import assert from "node:assert/strict";
import { test } from "node:test";
import type { KesherConfig } from "./config.js";
import { modelsEngine, type ModelsEngineOptions } from "./kesherd-models-engine.js";

// kesherd's token, as a kesherd started by hand has it.
process.env["KESHERD_TOKEN"] = "t";

type Seen = { method: string; path: string; body?: Record<string, unknown> };

/** A made-up kesherd: `routes` answers by "METHOD path"; anything else is 404. */
function kesherd(routes: Record<string, () => unknown>) {
  const seen: Seen[] = [];
  const fetcher = (async (url: URL, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    // The probe of where kesherd is.
    if (path === "/v1/version") return new Response("{}");
    const method = init.method ?? "GET";
    seen.push({ method, path, ...(typeof init.body === "string" ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}) });
    const answer = routes[`${method} ${path}`];
    return answer ? new Response(JSON.stringify(answer())) : new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  return { seen, fetcher };
}

function settings(owner: string): KesherConfig {
  return { kesherd: { enabled: true, owners: { models: owner }, url: "http://127.0.0.1:1", token: "t" }, engines: { lastModel: "old" }, activeModels: {} } as unknown as KesherConfig;
}

function options(config: KesherConfig, fetcher: typeof fetch, log: string[]): ModelsEngineOptions {
  return { config, dataDir: "/data", ready: true, fetch: fetcher, everyMs: 3_600_000, save: async () => void log.push("saved"), register: (url, key) => void log.push(`register ${url} ${key.length}`) };
}

test("with the models the app's, or in a worker, nothing is asked", () => {
  const { fetcher, seen } = kesherd({});
  assert.equal(modelsEngine(options(settings("app"), fetcher, [])), undefined);
  assert.equal(modelsEngine({ ...options(settings("kesherd"), fetcher, []), worker: true }), undefined);
  assert.equal(seen.length, 0);
});

test("while the group is not ready, a hand-edited settings file hands over nothing", () => {
  const { fetcher, seen } = kesherd({});
  const { ready: _, ...shipped } = options(settings("kesherd"), fetcher, []);
  assert.equal(modelsEngine(shipped), undefined);
  assert.equal(seen.length, 0);
});

test("an engine that stopped, or a kesherd that stopped answering, leaves no address or key behind", async () => {
  const log: string[] = [];
  let state: Record<string, unknown> | undefined = { hosted: true, keyHeld: true, baseUrl: "http://127.0.0.1:2/v1" };
  const { fetcher } = kesherd({
    "GET /api/engines/app": () => state,
    "POST /api/engines/app/key": () => ({ ok: true }),
  });
  const engine = modelsEngine(options(settings("kesherd"), fetcher, log))!;
  await engine.hosted();
  const registered = "register http://127.0.0.1:2/v1 64";
  const dropped = "register http://127.0.0.1:0/v1 0";
  await engine.sync();
  state = { hosted: true, keyHeld: true, baseUrl: "" };
  await engine.sync();
  await engine.sync();
  assert.deepEqual(log, [registered, dropped]);
  state = { hosted: true, keyHeld: true, baseUrl: "http://127.0.0.1:2/v1" };
  await engine.sync();
  state = undefined;
  await engine.sync();
  assert.deepEqual(log, [registered, dropped, registered, dropped]);
  await engine.close();
});

test("a kesherd that does not run the engines gets no key, and the app keeps them", async () => {
  const { fetcher, seen } = kesherd({});
  const engine = modelsEngine(options(settings("kesherd"), fetcher, []))!;
  assert.equal(await engine.hosted(), false);
  await engine.sync();
  await engine.close();
  assert.deepEqual(seen.map((s) => `${s.method} ${s.path}`), ["GET /api/engines/app"]);
});

test("a key that was not taken is taken back, and the app keeps its engines", async () => {
  const { fetcher, seen } = kesherd({ "GET /api/engines/app": () => ({ hosted: true }) });
  const engine = modelsEngine(options(settings("kesherd"), fetcher, []))!;
  assert.equal(await engine.hosted(), false);
  assert.deepEqual(seen.map((s) => s.method), ["GET", "POST", "DELETE"]);
});

test("a kesherd that runs them gets the key, its settings are saved before they are forgotten, and goodbye", async () => {
  const log: string[] = [];
  let keyHeld = false;
  const { fetcher, seen } = kesherd({
    "GET /api/engines/app": () => ({ hosted: true, keyHeld, baseUrl: "http://127.0.0.1:2/v1" }),
    "POST /api/engines/app/key": () => ({ ok: (keyHeld = true) }),
    "DELETE /api/engines/app/key": () => ({ ok: true }),
    "GET /api/engines/app/outbox": () => ({ seq: 2, changes: [{ seq: 2, path: ["engines", "lastModel"], value: "new" }, { seq: 1, path: ["remoteToken"], value: "x" }] }),
    "POST /api/engines/app/outbox": () => {
      log.push("applied");
      return { ok: true };
    },
  });
  const config = settings("kesherd");
  const engine = modelsEngine(options(config, fetcher, log))!;
  assert.equal(await engine.hosted(), true);
  await engine.sync();
  await engine.close();
  assert.equal(config.engines.lastModel, "new");
  assert.equal((config as unknown as { remoteToken?: string }).remoteToken, undefined);
  assert.deepEqual(log.slice(0, 3), ["register http://127.0.0.1:2/v1 64", "saved", "applied"]);
  const keys = seen.filter((s) => s.path === "/api/engines/app/key" && s.method === "POST");
  assert.match(String(keys[0]?.body?.["key"]), /^[0-9a-f]{64}$/);
  assert.equal(seen.at(-1)?.method, "DELETE");
});

test("an engine address off this computer gets no key", async () => {
  for (const baseUrl of ["http://192.0.2.1:2/v1", "https://example.com/v1", "file:///x"]) {
    const log: string[] = [];
    const { fetcher } = kesherd({
      "GET /api/engines/app": () => ({ hosted: true, keyHeld: true, baseUrl }),
      "POST /api/engines/app/key": () => ({ ok: true }),
    });
    const engine = modelsEngine(options(settings("kesherd"), fetcher, log))!;
    await engine.hosted();
    await engine.sync();
    await engine.close();
    assert.deepEqual(log, [], baseUrl);
  }
});

test("a load says why, the answer's refusal is told, and stopping unloads", async () => {
  let loaded = false;
  const { fetcher, seen } = kesherd({
    "GET /api/engines/app": () => ({ hosted: true, keyHeld: true, baseUrl: loaded ? "http://127.0.0.1:2/v1" : "" }),
    "POST /api/engines/app/key": () => ({ ok: true }),
    "POST /api/engines/app/load": () => (loaded ? { ok: false, error: "model load refused: m.gguf" } : { ok: (loaded = true) }),
    "POST /api/engines/app/stop": () => ({ ok: !(loaded = false) }),
    "GET /api/engines/app/outbox": () => ({ seq: 0, changes: [] }),
  });
  const engine = modelsEngine(options(settings("kesherd"), fetcher, []))!;
  assert.equal(await engine.hosted(), true);
  await engine.load("/m/m.gguf", { kind: "chat", byUser: true }, false);
  assert.equal(engine.running(), true);
  assert.deepEqual(seen.find((s) => s.path === "/api/engines/app/load")?.body, { modelPath: "/m/m.gguf", kind: "chat", byUser: true, game: false });
  await assert.rejects(engine.load("/m/m.gguf", { kind: "request" }, true), /model load refused/);
  await engine.stop();
  assert.equal(engine.running(), false);
  await engine.close();
});
