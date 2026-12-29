/**
 * The study avatar routes (K58): kesherd answers only the avatar's state, and only as the app would; the rest stay in
 * the app (docs/KESHERD.md, "Part 8C").
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { askKesherdRoute, type KesherdRead } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";
import { studyRoutes } from "./routes/study.js";
import { stopChild } from "./test-utils.js";

async function appFor(dir: string, kesherd?: KesherdRead) {
  const app = Fastify();
  await app.register(websocket);
  await studyRoutes(app, { paths: { root: dir }, lipSync: {} } as unknown as KesherServices, kesherd);
  return app;
}

test("the app sends kesherd's answer for the avatar state, and answers itself without one", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-avatar-"));
  let answer: string | undefined = '{"accepted":true,"clip":null}';
  const app = await appFor(dir, async () => answer);
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  assert.equal((await app.inject("/api/study/avatar")).body, answer);
  answer = undefined;
  assert.equal((await app.inject("/api/study/avatar")).body, '{"accepted":false,"clip":null}');
});

test("kesherd answers the avatar state as the app does, and declines the rest", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-avatar-"));
  const data = join(dir, "kesherd");
  await mkdir(data);
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const token = "test-token-0123456789";
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", data], { env: { ...process.env, KESHERD_TOKEN: token }, stdio: "ignore" });
  const app = await appFor(dir);
  t.after(async () => {
    await stopChild(child);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const ask = () => askKesherdRoute("/api/study/avatar", dir, { enabled: true, target: { url, token } });
  const same = async (what: string) => assert.equal(await ask(), (await app.inject("/api/study/avatar")).body, what);
  const folder = join(dir, "study", "avatar");
  const meta = (text: string) => writeFile(join(folder, "meta.json"), text);

  await same("nothing saved");
  await mkdir(folder, { recursive: true });
  assert.equal((await app.inject({ method: "POST", url: "/api/study/avatar/accept" })).statusCode, 200);
  await same("accepted, no clip");
  const upload = await app.inject({ method: "PUT", url: "/api/study/avatar/clip", headers: { "content-type": "video/webm" }, payload: Buffer.alloc(20_000, 1) });
  assert.equal(upload.statusCode, 200);
  await same("a clip");
  for (const accepted of ["false", "0", '""', "null", '"yes"', "[]"]) {
    await meta(`{"accepted":${accepted},"at":5}`);
    await same(`accepted ${accepted}`);
  }
  for (const text of ["{}", "not json", "null", "[]", '{"at":1.5}', '{"at":"later"}', '{"at":null}', '{ "at": 5 }']) {
    await meta(text);
    assert.equal(await ask(), undefined, text);
  }
  await rm(join(folder, "meta.json"));
  assert.equal(await ask(), undefined, "a clip with no saved time");
  assert.equal((await app.inject({ method: "DELETE", url: "/api/study/avatar/clip" })).statusCode, 200);
  await same("deleted");
  await mkdir(join(folder, "clip.webm"));
  assert.equal(await ask(), undefined, "the clip is a folder");

  for (const path of ["/api/study/avatar/clip", "/api/study/avatar/mode", "/api/study/avatar/camera", "/api/study/avatar/lipsync"]) {
    assert.equal(await askKesherdRoute(path, dir, { enabled: true, target: { url, token } }), undefined, path);
  }
});
