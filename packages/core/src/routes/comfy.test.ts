/** ComfyUI's status and settings routes answer by themselves when kesherd is off (K76). */
import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { comfyRoutes } from "./comfy.js";

/** The routes over a fake manager and settings; `kesherd` is off. */
async function setup() {
  let saved = 0;
  const config = { kesherd: { enabled: false }, comfyui: { port: 8188, autoStart: false } as { port: number; autoStart: boolean; folder?: string } };
  const s = {
    config,
    paths: { root: "." },
    saveConfig: async () => void saved++,
    comfy: { status: () => ({ installed: false, managed: false, running: false, url: "http://127.0.0.1:8188", log: ["hello"] }) },
  } as never;
  const app = Fastify();
  await comfyRoutes(app, s);
  return { app, config, saved: () => saved };
}

test("with kesherd off the app answers the status and keeps the settings itself", async () => {
  const { app, config, saved } = await setup();
  const view = await app.inject({ url: "/api/comfy" });
  assert.equal(view.statusCode, 200);
  assert.deepEqual(view.json(), { installed: false, managed: false, running: false, url: "http://127.0.0.1:8188", log: ["hello"], autoStart: false, port: 8188, ownFolder: null });
  const put = (payload: unknown) => app.inject({ method: "PUT", url: "/api/comfy", payload: payload as object });
  const saveOk = await put({ port: 9000, autoStart: true });
  assert.equal(saveOk.statusCode, 200);
  assert.deepEqual([config.comfyui.port, config.comfyui.autoStart, saved()], [9000, true, 1]);
  const badPort = await put({ port: 80 });
  assert.deepEqual([badPort.statusCode, badPort.json()], [400, { error: "Port: 1024 to 65535." }]);
  const badFolder = await put({ folder: "Z:\\no\\such\\folder" });
  assert.equal(badFolder.statusCode, 400);
  assert.equal(saved(), 1);
});
