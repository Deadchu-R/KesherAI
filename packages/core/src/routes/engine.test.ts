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

test("llama.cpp pin, installs and going back to the build before", async () => {
  const { writeFile, mkdir } = await import("node:fs/promises");
  const { EngineLedgerFile } = await import("../engine-pin.js");
  const engines = await mkdtemp(join(tmpdir(), "kesher-engines-"));
  const bin = (tag: string) => join(engines, "llama.cpp", tag, "llama-server");
  for (const tag of ["b100", "b200"]) {
    await mkdir(join(engines, "llama.cpp", tag), { recursive: true });
    await writeFile(bin(tag), "");
  }
  const asset = (tag: string) => [{ name: `llama-${tag}.zip`, sha256: "a".repeat(64) }];
  await new EngineLedgerFile(join(engines, "engine-installs.json")).save({ installs: [{ tag: "b200", binaryPath: bin("b200"), assets: asset("b200"), at: "x" }, { tag: "b100", build: "Windows, CPU", binaryPath: bin("b100"), assets: asset("b100"), at: "x" }] });
  let binary = bin("b200");
  let startOk = true;
  let saved = 0;
  const config = { engines: { llamaVersion: "b200", llamaServerPath: bin("b200") } as Record<string, unknown> };
  const s = {
    paths: { engines, models: engines },
    config,
    saveConfig: async () => void saved++,
    engine: {
      status: () => ({ running: false, binaryPath: binary, job: undefined }),
      switchBuild: async (p: string) => (startOk ? ((binary = p), { ok: true, version: "version: 1" }) : { ok: false, error: "missing dll" }),
    },
  } as unknown as KesherServices;
  const app = Fastify();
  await engineRoutes(app, s);
  try {
    const list = (await app.inject({ url: "/api/engines/llamacpp/installs" })).json() as { previous: string; installs: Array<{ tag: string; inUse: boolean }> };
    assert.equal(list.previous, "b100");
    assert.deepEqual(list.installs.map((i) => [i.tag, i.inUse]), [["b200", true], ["b100", false]]);
    startOk = false;
    const refused = await app.inject({ method: "POST", url: "/api/engines/llamacpp/rollback" });
    assert.equal(refused.statusCode, 409);
    assert.equal(config.engines.llamaVersion, "b200");
    startOk = true;
    const back = await app.inject({ method: "POST", url: "/api/engines/llamacpp/rollback" });
    assert.equal(back.statusCode, 200, back.body);
    assert.equal(config.engines.llamaVersion, "b100");
    assert.equal(config.engines.llamaServerPath, bin("b100"));
    assert.equal(config.engines.llamaBuild, "Windows, CPU");
    assert.equal((await app.inject({ method: "PUT", url: "/api/engines/llamacpp/pin", payload: { tag: "../x" } })).statusCode, 400);
    assert.equal(((await app.inject({ method: "PUT", url: "/api/engines/llamacpp/pin", payload: { tag: "b100" } })).json() as { pin: string }).pin, "b100");
    assert.equal(config.engines.llamaPin, "b100");
    assert.equal(((await app.inject({ method: "PUT", url: "/api/engines/llamacpp/pin", payload: { tag: null } })).json() as { pin: null }).pin, null);
    assert.ok(saved >= 3);
  } finally {
    await app.close();
    await rm(engines, { recursive: true, force: true });
  }
});
