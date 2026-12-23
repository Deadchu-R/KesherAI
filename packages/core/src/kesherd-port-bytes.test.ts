/** The identity check of the routes of bytes, events and Godot scenes moved to kesherd (design D6). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { askKesherdBytes, askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { unitySceneRoutes } from "./routes/unity-scene.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("bytes and events pass through; anything but a 200 is left to the app", async () => {
  const events: Array<[string, unknown]> = [];
  const answer = (status: number): typeof fetch => async () => new Response("abc", { status, headers: { "content-type": "application/octet-stream", "content-length": "3", "x-kesher-events": encodeURIComponent(JSON.stringify([["saved", { id: "א" }]])) } });
  const options = (status: number): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: answer(status), onEvent: (name, data) => events.push([name, data]) });
  const a = await askKesherdBytes("/api/x", "/data", options(200));
  assert.equal(a!.length, 3);
  assert.equal(Buffer.concat(await a!.body.toArray()).toString(), "abc");
  assert.deepEqual(events, [["saved", { id: "א" }]]);
  assert.equal(await askKesherdBytes("/api/x", "/data", options(503)), undefined);
  assert.equal(await askKesherdBytes("/api/x", "/data", { ...options(200), enabled: false }), undefined);
  assert.equal(events.length, 1);
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** Writes made-up files under a folder. */
async function files(root: string, entries: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(entries)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

/** A data folder, a running kesherd and an app without kesherd to compare it with. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-bytes "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    child.kill();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  await mkdir(join(dir, "up"));
  for (let i = 0; i < 100 && (await askKesherdRoute("/api/conversations/c/files", dir, options, { "x-kesher-folder": join(dir, "up") })) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  /** kesherd's answers are the app's: the text, or the bytes and their headers. */
  const same = async (url: string, headers: Record<string, string> = {}) => {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, `${url}: ${here.body}`);
    assert.equal(await askKesherdRoute(url, dir, options, headers), here.body, url);
  };
  const sameBytes = async (url: string, headers: Record<string, string> = {}) => {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, `${url}: ${here.body}`);
    const there = await askKesherdBytes(url, dir, options, headers);
    assert.ok(there, url);
    assert.deepEqual(Buffer.concat(await there.body.toArray()), here.rawPayload, url);
    assert.equal(there.type, here.headers["content-type"], url);
    assert.equal(there.disposition, here.headers["content-disposition"], url);
  };
  /** Left to the app. */
  const left = async (url: string, headers: Record<string, string> = {}) => assert.equal(await askKesherdRoute(url, dir, options, headers), undefined, url);
  return { dir, app, same, sameBytes, left, target: options.target };
}

test("Unity: an asset equals the app's", { skip }, async (t) => {
  const { dir, app, sameBytes, left } = await setup(t);
  await files(dir, { "u/Assets/m/a.fbx": "FBX\u0000", "u/Assets/p.JPG": "jpg", "u/Assets/s.cs": "x", "u/ProjectSettings/x": "" });
  await unitySceneRoutes(app);
  const project = `project=${encodeURIComponent(join(dir, "u"))}`;
  for (const path of ["Assets/m/a.fbx", "Assets/p.JPG"]) await sameBytes(`/api/unity/asset?${project}&path=${encodeURIComponent(path)}`);
  for (const path of ["Assets/s.cs", "Assets/../x.png", "assets/p.JPG", "Assets/none.png"]) await left(`/api/unity/asset?${project}&path=${encodeURIComponent(path)}`);
});
