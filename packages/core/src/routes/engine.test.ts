import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { KesherServices } from "../services.js";
import { engineRoutes } from "./engine.js";

// The "memory check" (fit) and "calibrate" routes only touch s.paths.models and
// s.config.modelFolders on a refused path, before any engine work runs, so a
// minimal fake is enough to prove they refuse a bad path.
async function badPathApp(): Promise<{ app: FastifyInstance; models: string; cleanup: () => Promise<void> }> {
  const models = await mkdtemp(join(tmpdir(), "kesher-models-"));
  const s = {
    paths: { models },
    config: { modelFolders: [] as Array<{ folder: string }> },
    engine: { status: () => ({ running: false, modelPath: undefined }) },
  } as unknown as KesherServices;
  const app = Fastify();
  await engineRoutes(app, s);
  return { app, models, cleanup: () => rm(models, { recursive: true, force: true }) };
}

test("/api/models/fit and /api/models/calibrate refuse paths outside the models folders", async () => {
  const { app, models, cleanup } = await badPathApp();
  try {
    const outside = join(tmpdir(), "kesher-not-a-model.gguf");
    assert.ok(!outside.toLowerCase().startsWith(models.toLowerCase()), "the path is really outside the models folder");
    const fit = await app.inject({ method: "POST", url: "/api/models/fit", payload: { modelPath: outside } });
    assert.equal(fit.statusCode, 400);
    assert.match(String((fit.json() as { error: string }).error), /models folder/i);
    const cal = await app.inject({ method: "POST", url: "/api/models/calibrate", payload: { modelPath: outside } });
    assert.equal(cal.statusCode, 400);
    assert.match(String((cal.json() as { error: string }).error), /models folder/i);
  } finally {
    await cleanup();
    await app.close();
  }
});

test("/api/models/fit and /api/models/calibrate refuse a file inside the models folder that is not a GGUF", async () => {
  const { app, models, cleanup } = await badPathApp();
  try {
    const notGguf = join(models, "notes.txt");
    const fit = await app.inject({ method: "POST", url: "/api/models/fit", payload: { modelPath: notGguf } });
    assert.equal(fit.statusCode, 400);
    assert.match(String((fit.json() as { error: string }).error), /GGUF/i);
    const cal = await app.inject({ method: "POST", url: "/api/models/calibrate", payload: { modelPath: notGguf } });
    assert.equal(cal.statusCode, 400);
    assert.match(String((cal.json() as { error: string }).error), /GGUF/i);
  } finally {
    await cleanup();
    await app.close();
  }
});

test("a load that another load overtook does not write its model into the settings", async () => {
  const { loadModel } = await import("./engine.js");
  let current = "";
  const config = { engines: { lastModel: "/m/new.gguf" }, activeModels: { chat: "llamacpp/new" } };
  const s = {
    guard: { touch: () => undefined },
    engine: { load: async (p: string) => void (p === "/m/old.gguf" ? (current = "/m/new.gguf") : (current = p)), status: () => ({ modelPath: current }), note: () => undefined },
    registerEngineProvider: () => undefined,
    config,
    saveConfig: async () => undefined,
  } as unknown as Parameters<typeof loadModel>[0];
  await loadModel(s, "/m/old.gguf");
  assert.deepEqual(config, { engines: { lastModel: "/m/new.gguf" }, activeModels: { chat: "llamacpp/new" } });
  await loadModel(s, "/m/other.gguf", "Other");
  assert.equal(config.engines.lastModel, "/m/other.gguf");
  assert.equal(config.activeModels.chat, "llamacpp/Other");
});

test("PUT /api/engines/llamacpp/settings saves kvAuto, passes it to the engine and refuses a non-boolean", async () => {
  const calls: Array<boolean | undefined> = [];
  const s = {
    config: { engines: {} as { kvAuto?: boolean } },
    saveConfig: async () => undefined,
    engine: { status: () => ({ running: false, kvAutoWhy: "8-bit context would not fit" }), setKvAuto: (on: boolean | undefined) => void calls.push(on) },
  } as unknown as KesherServices;
  const app = Fastify();
  await engineRoutes(app, s);
  try {
    const off = await app.inject({ method: "PUT", url: "/api/engines/llamacpp/settings", payload: { kvAuto: false } });
    assert.equal(off.statusCode, 200);
    assert.equal((off.json() as { kvAuto: boolean }).kvAuto, false);
    assert.equal(s.config.engines.kvAuto, false);
    const bad = await app.inject({ method: "PUT", url: "/api/engines/llamacpp/settings", payload: { kvAuto: "yes" } });
    assert.equal(bad.statusCode, 400);
    const reset = await app.inject({ method: "PUT", url: "/api/engines/llamacpp/settings", payload: { kvAuto: null } });
    assert.equal((reset.json() as { kvAuto: boolean; kvAutoWhy: string }).kvAuto, true);
    assert.equal(s.config.engines.kvAuto, undefined);
    assert.deepEqual(calls, [false, undefined]);
    assert.equal((reset.json() as { kvAutoWhy: string }).kvAutoWhy, "8-bit context would not fit");
  } finally {
    await app.close();
  }
});

test("PUT /api/engines/llamacpp/settings takes as draft model only a listed model, or none", async () => {
  const calls: Array<string | undefined> = [];
  const s = {
    config: { engines: {} as { draftModel?: string } },
    saveConfig: async () => undefined,
    localModels: async () => [{ path: "/m/draft.gguf", name: "draft.gguf", size: 1 }],
    engine: { status: () => ({ running: false }), setDraftModel: (p: string | undefined) => void calls.push(p) },
  } as unknown as KesherServices;
  const app = Fastify();
  await engineRoutes(app, s);
  try {
    const put = (draftModel: unknown) => app.inject({ method: "PUT", url: "/api/engines/llamacpp/settings", payload: { draftModel } });
    assert.equal((await put("/etc/passwd")).statusCode, 400);
    assert.equal((await put(5)).statusCode, 400);
    assert.equal((await put("/m/draft.gguf")).json().draftModel, "/m/draft.gguf");
    assert.equal((await put(null)).json().draftModel, null);
    assert.equal(s.config.engines.draftModel, undefined);
    assert.deepEqual(calls, ["/m/draft.gguf", undefined]);
  } finally {
    await app.close();
  }
});

test("while the new engine runs the local models, a load is asked of it and the app's settings are not written", async () => {
  const { loadModel } = await import("./engine.js");
  const asked: string[] = [];
  const s = {
    modelsEngine: { hosted: async () => true, load: async (path: string) => void asked.push(path) },
    engine: { note: () => undefined },
  } as unknown as Parameters<typeof loadModel>[0];
  assert.equal(await loadModel(s, "/m/My Model.gguf"), "llamacpp/My-Model");
  assert.deepEqual(asked, ["/m/My Model.gguf"]);
});
