/**
 * A guest's scene reads and the typing beats of a shared chat: the same answers by the app alone and through kesherd
 * (with KESHERD_BIN).
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerRemoteAuth } from "./auth.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { guestRoutes } from "./routes/guests.js";
import type { KesherServices } from "./services.js";
import { ChatLive, OWNER_TYPING } from "./shared-chat.js";
import { TypingHolder } from "./typing-holder.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const BIN = process.env.KESHERD_BIN;
const TOKEN = "guest-live-token-123";

async function folder(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "guest-live-"));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

async function kesherd(t: TestContext, dir: string, roots: string[] = []): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, roots)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return url;
}

/** A shared folder with a Godot and a Unity project, private files, and a link with a plain name to one. */
async function shared(dir: string): Promise<string> {
  const ws = join(dir, "ws");
  const godot = join(ws, "my game");
  const unity = join(ws, "unity");
  for (const d of [join(godot, ".ssh"), join(unity, "Assets", "Scenes"), join(unity, "ProjectSettings")]) await mkdir(d, { recursive: true });
  await writeFile(join(godot, "project.godot"), "config_version=5\n");
  await writeFile(join(godot, "main.tscn"), '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n\n[node name="Crate" type="MeshInstance3D" parent="."]\n');
  await writeFile(join(godot, "שלום 1.png"), "picture");
  await writeFile(join(godot, ".env"), "SECRET=1");
  await writeFile(join(godot, ".ssh", "a.png"), "private");
  await writeFile(join(unity, "Assets", "Scenes", "a.unity"), "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!1 &1\nGameObject:\n  m_Name: Crate\n  m_Component:\n  - component: {fileID: 2}\n--- !u!4 &2\nTransform:\n  m_GameObject: {fileID: 1}\n  m_Father: {fileID: 0}\n");
  await writeFile(join(unity, "Assets", "rock.obj"), "v 0 0 0\n");
  await symlink(join(godot, ".env"), join(godot, "plain.png")).catch(() => undefined);
  return ws;
}

const GODOT = "engine=godot&project=my%20game&scene=res%3A%2F%2Fmain.tscn";
const UNITY = "engine=unity&project=unity&scene=Assets%2FScenes%2Fa.unity";
const READS = [
  "/api/guest/scenes",
  `/api/guest/scene?${GODOT}`,
  `/api/guest/scene?${UNITY}`,
  `/api/guest/scene/asset?${GODOT}&path=${encodeURIComponent("res://שלום 1.png")}`,
  `/api/guest/scene/asset?${UNITY}&path=Assets%2Frock.obj`,
  `/api/guest/scene/asset?${GODOT}&path=res%3A%2F%2Fplain.png`,
  `/api/guest/scene/asset?${GODOT}&path=res%3A%2F%2F.ssh%2Fa.png`,
  `/api/guest/scene/asset?${GODOT}&path=res%3A%2F%2F.env`,
  `/api/guest/scene/asset?${GODOT}&path=res%3A%2F%2Fnone.png`,
  `/api/guest/scene/asset?${GODOT}&path=a.png&path=b.png`,
  `/api/guest/scene?engine=godot&project=..&scene=res%3A%2F%2Fmain.tscn`,
  `/api/guest/scene?engine=godot&project=my%20game&scene=res%3A%2F%2Fnone.tscn`,
];

/** What a guest is answered for each of {@link READS}. */
async function reads(dir: string, ws: string, url?: string) {
  const app = Fastify();
  const device = { id: "d1", name: "Dana (guest)", scope: "project:p1:read", createdAt: "2026-01-01T00:00:00.000Z" };
  registerRemoteAuth(app, () => "secret-token-123", {}, undefined, { find: () => device, seen: () => undefined, devicesOnly: () => false, idleDays: () => 0 });
  await guestRoutes(app, {
    paths: { root: dir },
    config: { remote: { devices: [device], guestDailyLimit: 5, guestNightAlert: false, guestBanned: [] }, ...(url ? { kesherd: { enabled: true, url, token: TOKEN } } : {}) },
    library: { getProject: () => ({ id: "p1", name: "p1", workspace: ws }) },
    notifier: { send: async () => undefined },
    plugins: { ui: () => ({ pages: [] }) },
  } as unknown as KesherServices);
  const out: unknown[] = [];
  for (const path of READS) {
    const r = await app.inject({ url: path, remoteAddress: "203.0.113.9", headers: { host: "kesher.example", authorization: "Bearer kd_guest" } });
    const json = String(r.headers["content-type"]).includes("json");
    const body = json ? (r.json() as { editor?: unknown }) : r.body;
    // The files key differs from run to run.
    if (typeof body === "object") delete body.editor;
    out.push([path, r.statusCode, r.headers["content-type"], r.headers["content-disposition"], body]);
  }
  await app.close();
  return out;
}

test("a guest's scene reads are the same through kesherd", { skip: !BIN }, async (t) => {
  const top = await folder(t);
  // Beside the app's data folder: nothing inside it is a root.
  const dir = join(top, "data");
  await mkdir(dir);
  const ws = await shared(top);
  const mine = await reads(dir, ws);
  const url = await kesherd(t, dir, [ws]);
  // The app takes the token from its environment, as when it started kesherd by hand.
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
  });
  const answered: string[] = [];
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const r = await real(input, init);
    const at = new URL(String(input));
    if (r.status === 200) answered.push(at.pathname);
    return r;
  });
  assert.deepEqual(await reads(dir, ws, url), mine);
  for (const path of ["/api/godot/scenes", "/api/unity/scenes", "/store/guest/godot/scene", "/store/guest/unity/scene", "/store/guest/godot/asset", "/store/guest/unity/asset"]) assert.ok(answered.includes(path), `kesherd answered ${path}: ${answered.join(" ")}`);
  assert.equal(answered.filter((p) => p.endsWith("/asset")).length, 2, "only the two files a guest may have");

  // Asked directly (as the app never does), kesherd still gives no private and no outside file.
  const project = join(ws, "my game");
  for (const path of ["plain.png", ".ssh/a.png", ".env", "../unity/Assets/rock.obj", "main.tscn"]) {
    const r = await real(`${url}/store/guest/godot/asset?${new URLSearchParams({ project, path })}`, { headers: { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(dir) } });
    assert.equal(r.status, 503, path);
  }
});

/** The same beats by whoever holds them. */
async function beats(holder: TypingHolder) {
  return [
    await holder.beat("c1", "d1", "Dana"),
    await holder.beat("c1", "d1", "Dana"),
    await holder.beat("c1", "d2", "נועה 😀"),
    await holder.beat("c1", OWNER_TYPING, ""),
    await holder.read("c1"),
    await holder.read("c1", "d1"),
    await holder.read("c2"),
    await holder.stop("c1", "d1"),
    await holder.stop("c1", OWNER_TYPING),
    await holder.read("c1"),
  ];
}

test("the app and kesherd keep who is typing the same way, and never both", { skip: !BIN }, async (t) => {
  const dir = await folder(t);
  const mine = await beats(new TypingHolder(dir, new ChatLive()));
  const url = await kesherd(t, dir);
  let on = true;
  const options = (): KesherdPortOptions | undefined => (on ? { enabled: true, target: { url, token: TOKEN } } : undefined);
  const live = new ChatLive();
  const holder = new TypingHolder(dir, live, options);
  assert.deepEqual(await beats(holder), mine);
  assert.deepEqual(live.typingIn("c1"), [], "kesherd held them");
  on = false;
  await holder.beat("c3", "d1", "Dana");
  on = true;
  assert.deepEqual((await holder.read("c3")).typing, ["Dana"]);
  assert.deepEqual(live.typingIn("c3"), ["Dana"], "the app keeps them from then on");
});
