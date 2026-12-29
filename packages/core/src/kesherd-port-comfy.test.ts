/** The identity checks of the ComfyUI reads moved to kesherd (K76, design D6): the chip's live read and the job list. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { readComfyJobs } from "./comfy-jobs.js";
import { readComfyLive } from "./comfy-live.js";
import type { ComfyStatus } from "./comfy-manager.js";
import { askKesherdFor, askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { comfyRoutes } from "./routes/comfy.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A server on a free loopback port. */
async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as { port: number }).port;
}

test("kesherd answers the ComfyUI chip as the app does (K76)", { skip }, async (t) => {
  let queue = { status: 200, body: JSON.stringify({ queue_running: [[1]], queue_pending: [[2], [3]] }) };
  const comfy = createServer((_req, res) => res.writeHead(queue.status, { "content-type": "application/json" }).end(queue.body));
  const comfyPort = await listen(comfy);
  const free = createServer();
  const port = await listen(free);
  free.close();
  const dir = await mkdtemp(join(tmpdir(), "kesherd-comfy "));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    comfy.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (status: ComfyStatus) =>
    askKesherdRoute("/api/comfy/live", dir, options, { "x-kesher-comfy": JSON.stringify({ url: status.url, installed: status.installed, managed: status.managed && status.running, ...(status.phase ? { phase: status.phase } : {}) }) });
  const status = { url: `http://127.0.0.1:${comfyPort}`, installed: true, managed: true, running: true, phase: "starting" } as unknown as ComfyStatus;
  for (let i = 0; i < 100 && (await ask(status)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  for (const answer of [queue, { status: 200, body: "{}" }, { status: 500, body: "{}" }, { status: 200, body: "not json" }]) {
    queue = answer;
    assert.equal(await ask(status), JSON.stringify(await readComfyLive(status)), answer.body);
  }
});

/** A built kesherd with its own data folder, waited for. */
async function start(t: TestContext) {
  const free = createServer();
  const port = await listen(free);
  free.close();
  const dir = await mkdtemp(join(tmpdir(), "kesherd-comfy "));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100 && !(await fetch(url).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
  const s = { config: { kesherd: { enabled: true }, comfyui: {} }, paths: { root: dir }, kesherd: { target: async () => ({ url, token: TOKEN }) } };
  return s;
}

test("the live route itself is answered by kesherd (K76)", { skip }, async (t) => {
  let asked = 0;
  const comfy = createServer((_req, res) => {
    asked++;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ queue_running: [[1]], queue_pending: [] }));
  });
  const url = `http://127.0.0.1:${await listen(comfy)}`;
  const s = await start(t);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    comfy.close();
  });
  await comfyRoutes(app, { ...s, comfy: { status: () => ({ url, installed: true, managed: false, running: false }) } } as never);
  const real = globalThis.fetch;
  const own: string[] = [];
  t.mock.method(globalThis, "fetch", (to: string | URL | Request, init?: RequestInit) => {
    if (String(to).startsWith(url)) own.push(String(to));
    return real(to, init);
  });
  const r = await app.inject({ url: "/api/comfy/live" });
  assert.equal(r.body, '{"installed":true,"managed":false,"up":true,"running":1,"pending":0}');
  assert.deepEqual(own, [], "the app asked ComfyUI itself");
  assert.equal(asked, 1);
});

test("kesherd reads ComfyUI's jobs as the app does (K76)", { skip }, async (t) => {
  const graph = { "1": { class_type: "CLIPTextEncode", inputs: { text: " a red\n\tfox  " } } };
  let queue = { status: 200, body: JSON.stringify({ queue_running: [[0, "run-1", graph]], queue_pending: [[1, "wait-1", {}], [2, "bad id", {}], "no"] }) };
  let history = {
    status: 200,
    body: JSON.stringify({
      old: { prompt: [0, "old", graph], outputs: { "9": { images: [{ filename: "a.png" }] }, "3": { gifs: [{ filename: "clip.webp" }, { filename: "" }] } }, status: { status_str: "success" } },
      broken: { status: { status_str: "error", messages: [["execution_error", { exception_message: "  out of\nmemory " }]] } },
      stopped: { outputs: {}, status: { messages: [["execution_interrupted", {}]] } },
      "run-1": { outputs: {} },
      "7": { prompt: [0, "7", { "2": { class_type: "Other", inputs: { tags: "lofi" } } }], outputs: { "1": { audio: [{ filename: "s.flac" }], "3d": [{ filename: "m.glb" }] } } },
    }),
  };
  const seen: string[] = [];
  const comfy = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    const answer = req.url === "/queue" ? queue : history;
    res.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body);
  });
  const url = `http://127.0.0.1:${await listen(comfy)}`;
  const s = await start(t);
  t.after(() => void comfy.close());
  let moved: string | undefined;
  const kesherd = async (base: string) => (moved = await askKesherdFor("/api/comfy/jobs", s as never, { "x-kesher-comfy": JSON.stringify({ url: base }) }, undefined, 3000));
  const read = () => readComfyJobs({ url: () => url, kesherd });

  const theirs = await readComfyJobs({ url: () => url });
  seen.length = 0;
  assert.equal(JSON.stringify(await read()), JSON.stringify(theirs));
  assert.equal(moved, JSON.stringify(theirs), "kesherd answered, not the fallback");
  assert.deepEqual(seen.sort(), ["GET /history?max_items=20", "GET /queue"]);

  // Half an answer, or none: kesherd declines and the app reads ComfyUI itself.
  const good = { queue, history };
  for (const bad of [{ queue: { status: 500, body: "{}" } }, { history: { status: 200, body: "not json" } }, { queue: { status: 500, body: "" }, history: { status: 500, body: "" } }]) {
    ({ queue, history } = { ...good, ...bad });
    assert.deepEqual(await read(), await readComfyJobs({ url: () => url }));
    assert.equal(moved, undefined);
  }
});
