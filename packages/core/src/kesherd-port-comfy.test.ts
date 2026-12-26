/** The identity check of the ComfyUI chip's live read moved to kesherd (K76, design D6). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readComfyLive } from "./comfy-live.js";
import type { ComfyStatus } from "./comfy-manager.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdData } from "./test-utils.js";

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
    child.kill();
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
