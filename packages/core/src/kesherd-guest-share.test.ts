/** How much of kesherd a shared project's guests use at once (a stand-in kesherd that answers when told to). */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerRemoteAuth } from "./auth.js";
import { guestRoutes } from "./routes/guests.js";
import type { KesherServices } from "./services.js";
import { ChatLive } from "./shared-chat.js";
import { TypingHolder } from "./typing-holder.js";

const TOKEN = "guest-share-token-123";

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(done(), "timed out");
}

async function folder(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "guest-share-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a shared scene's files come through kesherd a few at a time, the others from the app", async (t) => {
  const dir = await folder(t);
  const ws = join(dir, "ws");
  await mkdir(join(ws, "game"), { recursive: true });
  await writeFile(join(ws, "game", "project.godot"), "config_version=5\n");
  await writeFile(join(ws, "game", "a.tscn"), "[gd_scene format=3]\n");
  await writeFile(join(ws, "game", "p.png"), "picture");

  // Keeps each answer open until `finish`.
  const held: ServerResponse[] = [];
  const stand = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "image/png", "content-length": "7", "content-disposition": "attachment" });
    res.flushHeaders();
    held.push(res);
  });
  await new Promise<void>((done) => stand.listen(0, "127.0.0.1", done));
  t.after(() => {
    stand.closeAllConnections();
    stand.close();
  });
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
  });

  const app = Fastify();
  const devices = ["d1", "d2", "d3"].map((id) => ({ id, name: `${id} (guest)`, scope: "project:p1:read", createdAt: "2026-01-01T00:00:00.000Z" }));
  registerRemoteAuth(app, () => "secret-token-123", {}, undefined, { find: (key: string) => devices.find((d) => key.endsWith(d.id)), seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  await guestRoutes(app, {
    paths: { root: dir },
    config: { remote: { devices, guestDailyLimit: 5, guestNightAlert: false, guestBanned: [] }, kesherd: { enabled: true, url: `http://127.0.0.1:${(stand.address() as { port: number }).port}`, token: TOKEN } },
    library: { getProject: () => ({ id: "p1", name: "p1", workspace: ws }) },
    notifier: { send: async () => undefined },
    plugins: { ui: () => ({ pages: [] }) },
  } as unknown as KesherServices);
  t.after(() => app.close());

  let answered = 0;
  const get = (id: string) =>
    app
      .inject({ url: "/api/guest/scene/asset?engine=godot&project=game&scene=res%3A%2F%2Fa.tscn&path=res%3A%2F%2Fp.png", remoteAddress: "203.0.113.9", headers: { host: "kesher.example", authorization: `Bearer kd_${id}` } })
      .then((r) => {
        answered++;
        return [r.statusCode, r.body];
      });
  const finish = () => held.splice(0).forEach((res) => res.end("picture"));
  const all: Array<ReturnType<typeof get>> = [];
  const ask = (id: string, n: number) => {
    for (let i = 0; i < n; i++) all.push(get(id));
  };

  // One guest: four through kesherd, the rest from the app.
  ask("d1", 7);
  await until(() => held.length + answered === 7);
  assert.equal(held.length, 4);
  // All guests together: eight.
  ask("d2", 4);
  ask("d3", 4);
  await until(() => held.length + answered === 15);
  assert.equal(held.length, 8);
  finish();
  for (const r of await Promise.all(all)) assert.deepEqual(r, [200, "picture"]);
  // Finished ones make room again.
  ask("d3", 4);
  await until(() => held.length === 4);
  finish();
  await Promise.all(all);
});

test("a guest has one typing beat on its way to kesherd at a time", async (t) => {
  const dir = await folder(t);
  const sent: Array<() => void> = [];
  const fetch = (() => new Promise<Response>((done) => sent.push(() => done(new Response('{"ok":true}'))))) as typeof globalThis.fetch;
  const holder = new TypingHolder(dir, new ChatLive(), () => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch }));
  const first = holder.beat("c0", "d1", "Dana");
  await until(() => sent.length === 1);
  const more = Array.from({ length: 20 }, (_, i) => holder.beat(`c${i}`, "d1", "Dana"));
  const other = holder.beat("c0", "d2", "Noa");
  // The guest's others are answered at once, while the first is still on its way.
  let turned = 0;
  for (const p of more) void p.then((ok) => void (ok || turned++));
  await until(() => turned === 20);
  sent[0]!();
  await until(() => sent.length === 2);
  sent[1]!();
  assert.equal(await first, true);
  assert.equal(await other, true);
  assert.deepEqual(await Promise.all(more), Array.from({ length: 20 }, () => false));
  // Within a second in the same chat: answered without asking.
  assert.equal(await holder.beat("c0", "d1", "Dana"), false);
  assert.equal(sent.length, 2);
});
