/**
 * The app's side of the models group against a built kesherd (KESHERD_BIN=<path to the program>; skipped without it) and
 * a made-up llama-server: the key, a load, the settings that follow, unload and goodbye. No model and no card are used.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { KesherConfig } from "./config.js";
import { modelsEngine } from "./kesherd-models-engine.js";
import { kesherdChild, kesherdData, removeAfterKesherd } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Answers `/health`, and `/who` only to the key it was started with. */
const FAKE = `#!${process.execPath}
const http = require("node:http");
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
http.createServer((req, res) => {
  const known = req.url === "/health" || req.headers.authorization === "Bearer " + process.env.LLAMA_API_KEY;
  res.writeHead(known ? 200 : 401, { "content-type": "application/json" });
  res.end('{"status":"ok"}');
}).listen(port, "127.0.0.1");
`;

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 30_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// The made-up llama-server is a script, which Windows does not start by this name.
test("a built kesherd loads for the app and keeps nothing after goodbye", { skip: !process.env["KESHERD_BIN"] || process.platform === "win32" }, async (t) => {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), "kesher-models-host-")));
  t.after(() => removeAfterKesherd(dataDir));
  const models = join(dataDir, "models");
  await mkdir(models);
  await mkdir(join(dataDir, "engines"));
  const model = join(models, "m.gguf");
  await writeFile(model, "GGUF made up");
  const program = join(dataDir, "engines", "llama-server");
  await writeFile(program, FAKE);
  await chmod(program, 0o755);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const config = { kesherd: { enabled: true, owners: { models: "kesherd" }, url, token: TOKEN }, engines: { llamaServerPath: program, noDayLoads: false }, activeModels: {} };
  await writeFile(join(dataDir, "config.json"), JSON.stringify(config));
  process.env["KESHERD_TOKEN"] = TOKEN;
  const env = { ...process.env, ...(await kesherdData(dataDir, [models])) };
  const child = kesherdChild(spawn(process.env["KESHERD_BIN"]!, ["--port", String(port)], { env, stdio: "ignore" }));
  t.after(() => child.kill("SIGKILL"));
  await until(() => fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false), "kesherd to start");

  const app = structuredClone(config) as unknown as KesherConfig;
  let registered: { url: string; key: string } | undefined;
  const engine = modelsEngine({ config: app, dataDir, ready: true, save: async () => {}, register: (baseUrl, apiKey) => (registered = { url: baseUrl, key: apiKey }), everyMs: 500 })!;
  t.after(() => engine.close());
  assert.equal(await engine.hosted(), true);
  const answers = (key = registered!.key) => fetch(`${registered!.url}/models`, { headers: { authorization: `Bearer ${key}` } }).then((r) => r.status, () => 0);

  await assert.rejects(engine.load(model, { kind: "request" }, true), /game running/);
  await assert.rejects(engine.load(join(dataDir, "config.json"), { kind: "chosen" }, false));
  await engine.load(model, { kind: "chosen" }, false);
  assert.equal(engine.running(), true);
  assert.equal(await answers(), 200);
  assert.equal(await answers("another"), 401);
  await engine.sync();
  assert.equal(app.engines.lastModel, model);
  assert.equal(app.activeModels.chat, "llamacpp/m");
  assert.equal((await engine.view())?.["running"], true);

  // Where the engine was: the registration moves away from it once it stops.
  const first = { ...registered! };
  const at = (where: { url: string; key: string }) => () => fetch(`${where.url}/models`, { headers: { authorization: `Bearer ${where.key}` } }).then((r) => r.status, () => 0);
  await engine.stop();
  assert.equal(engine.running(), false);
  assert.deepEqual(registered, { url: "http://127.0.0.1:0/v1", key: "" });
  await until(async () => (await at(first)()) === 0, "the engine to stop");

  await engine.load(model, { kind: "chosen" }, false);
  assert.equal(await answers(), 200);
  const second = { ...registered! };
  await engine.close();
  await until(async () => (await at(second)()) === 0, "goodbye to stop the engine");
});
