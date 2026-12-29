/** The identity check of the picture's info kesherd reads for the app (routes/image-edit.ts), on made-up pictures. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { AssetStore } from "./assets.js";
import { askKesherdFor } from "./kesherd-port.js";
import { imageEditRoutes } from "./routes/image-edit.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A header that claims this size; no pixels follow. */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

const PICTURES: Array<[string, Buffer]> = [
  ["image/png", png(640, 480)],
  ["image/png", png(0xffffffff, 0xffffffff)], // a decompression bomb's header: nothing is decoded
  ["image/png", png(1, 1).subarray(0, 20)],
  ["image/gif", Buffer.from("GIF89a\x40\x01\xf0\x00\x00", "latin1")],
  ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, 0, 70, 0, 90, 1])],
  ["image/jpeg", Buffer.from([0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
  ["image/webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")],
];

test("a picture's info: kesherd's answer equals the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-image "));
  const folder = join(dir, "assets תמונות");
  await mkdir(folder, { recursive: true });
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [folder])) }, stdio: "ignore" });
  const apps: FastifyInstance[] = [];
  t.after(async () => {
    await stopChild(child);
    for (const app of apps) await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const assets = new AssetStore(folder);
  const services = (enabled: boolean) => ({ assets, paths: { root: dir, assets: folder }, config: { kesherd: { enabled } }, kesherd: { target: () => ({ url, token: TOKEN }) } }) as unknown as KesherServices;
  const [here, there] = await Promise.all([false, true].map(async (enabled) => {
    const app = Fastify();
    apps.push(app);
    await imageEditRoutes(app, services(enabled));
    return app;
  }));
  const ids: string[] = [];
  for (const [mime, data] of PICTURES) ids.push((await assets.save(data, mime)).id);
  ids.push((await assets.save(png(2, 3), "image/png", { sourceModelId: "local:דגם", meta: { prompt: 'חתול "ו" \n 🐈', version: 3, parent: ids[0]!, op: "crop" } })).id);
  ids.push((await assets.save(png(2, 3), "image/png", { sourceModelId: "", meta: { prompt: 7, version: "2", parent: null } })).id);
  const video = (await assets.save(png(2, 3), "video/mp4")).id;

  for (const id of [...ids, video, "00000000-0000-0000-0000-000000000000", "nope"]) {
    const a = await here!.inject({ url: `/api/images/${id}/info` });
    const b = await there!.inject({ url: `/api/images/${id}/info` });
    assert.equal(b.statusCode, a.statusCode, id);
    assert.equal(b.body, a.body, id);
  }
  // The pictures above were kesherd's answers, not the app's own after a refusal.
  for (const id of ids) assert.ok(await askKesherdFor("/api/images/info", services(true), undefined, { method: "POST", body: { dir: folder, id } }), id);
  assert.equal(await askKesherdFor("/api/images/info", services(true), undefined, { method: "POST", body: { dir: folder, id: video } }), undefined);
});
