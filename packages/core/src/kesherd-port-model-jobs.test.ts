/** The identity check of the "Models per job" card with kesherd picking the rows (docs/KESHERD.md, K136). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createKesherServer } from "./server.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

test("models per job: the same card with kesherd picking the rows", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-model-jobs-"));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(join(dir, "data"))) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const real = globalThis.fetch;
  for (let i = 0; i < 100; i++) {
    if (await real(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  let answered = 0;
  globalThis.fetch = (async (input, init) => {
    const response = await real(input, init);
    if (String(input) === `${url}/v1/model-jobs` && response.status === 200) answered++;
    return response;
  }) as typeof fetch;
  const server = await createKesherServer({ dataDir: join(dir, "data"), autodetect: false, pluginRoots: [] });
  t.after(async () => {
    globalThis.fetch = real;
    await stopChild(child);
    await server.app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const s = server.services;
  s.kesherd = { target: () => ({ url, token: TOKEN }) } as never;

  const chosen = [{}, { chat: "llamacpp/gone", image: "sdcpp/gone.safetensors", video: "comfyui/v", embedding: "ollama/e", music: "comfyui/m" }];
  for (const [i, models] of chosen.entries()) {
    Object.assign(s.config.activeModels, models);
    for (const lang of ["he", "en"]) {
      const bodies = [];
      for (const enabled of [false, true]) {
        s.config.kesherd.enabled = enabled;
        const before = answered;
        const res = await server.app.inject({ method: "GET", url: `/api/models/jobs?lang=${lang}` });
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(answered - before, enabled ? 1 : 0, `from kesherd: ${i} ${lang}`);
        const { freeGb: _free, ...body } = res.json() as Record<string, unknown>;
        bodies.push(body);
      }
      assert.deepEqual(bodies[1], bodies[0], `${i} ${lang}`);
    }
  }
});
