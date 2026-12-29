/**
 * Shared projects (docs/KESHERD.md, "Step 4"): scene locks, invites, shares and the live rooms of open scenes, each kept
 * by the app alone and by kesherd (with KESHERD_BIN), and who may reach the routes over them.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { registerRemoteAuth } from "./auth.js";
import { LockStore } from "./collab-lock-store.js";
import { shownLock } from "./collab-locks.js";
import { GuestInvites } from "./guests.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { guestRoutes } from "./routes/guests.js";
import { sharedChatRoutes } from "./routes/shared-chat.js";
import { roomRoutes } from "./routes/rooms.js";
import { shareRoutes } from "./routes/shares.js";
import { SceneHolder } from "./scene-holder.js";
import type { KesherServices } from "./services.js";
import { ShareStore } from "./shares.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
const BIN = process.env.KESHERD_BIN;
type Kesherd = (() => KesherdPortOptions) | undefined;

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd collab "));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

/** kesherd of the app whose data folder is `dir`: how the stores reach it, and its address. */
async function kesherd(t: TestContext, dir: string) {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  let asked = 0;
  const counted: typeof fetch = (input, init) => (asked++, fetch(input, init));
  return { url, asked: () => asked, options: (): KesherdPortOptions => ({ enabled: true, target: { url, token: TOKEN }, fetch: counted }) };
}

/** What one run of the stores answers, without what differs from run to run (ids, tokens, times). */
async function script(dir: string, k: Kesherd) {
  const out: unknown[] = [];
  const locks = new LockStore(join(dir, "collab-locks.json"), Date.now, k);
  const take = async (key: string, owner: string, holder: string, override = false) => {
    const r = await locks.take("p1", key, owner, 60_000, override, holder);
    out.push(r.ok ? { ok: true, renewed: r.renewed, lock: { ...shownLock(r.lock), takenAt: 0, expiresAt: 0 } } : { ...r, ...("expiresAt" in r ? { expiresAt: 0 } : {}) });
  };
  await take("a.tscn", "Dana", "d1");
  await take("a.tscn", "Dana", "d1");
  await take("a.tscn", "Dana", "d2");
  await take("a.tscn", "Noa", "d3");
  await take("../x", "Dana", "d1");
  await take("b.tscn#Door", "שלום", "d2");
  out.push(await locks.release("p1", "a.tscn", "d2"), (await locks.list("p1")).map((l) => [l.key, l.owner, l.holder]));
  await take("a.tscn", "Owner", "owner", true);
  out.push(await locks.releaseAll("d2"), await locks.release("p1", "a.tscn", "owner", true), await locks.list("p1"));

  const invites = new GuestInvites(join(dir, "guest-invites.json"), k);
  const made = await invites.create("p1", "edit", 2);
  const other = await invites.create("p1", "read", 1, "A@b.co");
  // Many at once: the invite gives one of them its key.
  const used = await Promise.all(Array.from({ length: 6 }, (_, i) => invites.use(made.token, `Guest ${i} <x>`)));
  out.push(used.filter(Boolean).map((i) => [i!.role, i!.projectId, i!.usedBy!.replace(/\d/, "n")]));
  out.push(await invites.cancel(made.invite.id), await invites.cancel(other.invite.id), await invites.cancel(other.invite.id));
  out.push((await invites.list("p1")).map((i) => [i.role, !!i.usedAt, "hash" in i]));

  const shares = new ShareStore(join(dir, "shares.json"), k);
  const s = await shares.share("c1", "A chat", [{ role: "user", text: "שלום 😀" }], 7);
  await shares.share("c2", "Two", [{ role: "user", text: "two" }], 0);
  const again = await shares.share("c1", "Renamed", [{ role: "assistant", text: "a" }], 1);
  out.push(again.id === s.id, again.token === s.token);
  out.push((await shares.open(s.token))?.views, (await shares.open(s.token))?.views);
  out.push(await shares.setReplies("c1", () => ({ on: true, until: null, tools: false, perMinute: 6, muted: ["d1"] })));
  out.push(await shares.setReplies("c1", () => ({ error: "no" })), await shares.setReplies("none", () => ({ error: "no" })));
  out.push((await shares.list()).map((x) => [x.convId, x.title, x.messages, x.views, x.replies?.on ?? null]).sort());
  out.push(await shares.revoke("c2"), await shares.revoke("c2"), (await shares.list()).length);
  return out;
}

test("the app and kesherd change the locks, invites and shares the same way", { skip: !BIN }, async (t) => {
  const [app, theirs] = [await folder(t), await folder(t)];
  const k = await kesherd(t, theirs);
  assert.deepEqual(await script(theirs, k.options), await script(app, undefined));
  assert.ok(k.asked() > 20, `kesherd made the changes (${k.asked()})`);
  assert.deepEqual((await readdir(theirs)).filter((n) => /\.(lock|tmp)$/.test(n)), []);
});

test("the app and kesherd write one file at once and lose nothing", { skip: !BIN }, async (t) => {
  const dir = await folder(t);
  const k = await kesherd(t, dir);
  const file = join(dir, "collab-locks.json");
  const [own, theirs] = [new LockStore(file), new LockStore(file, Date.now, k.options)];
  const names = Array.from({ length: 30 }, (_, i) => `s${String(i).padStart(2, "0")}.tscn`);
  await Promise.all(names.map((key, i) => (i % 2 ? own : theirs).take("p1", key, "Dana", 600_000, false, "d1")));
  assert.deepEqual((await own.list("p1")).map((l) => l.key).sort(), names);
});

test("a saved list that cannot be read is said without naming a folder", async (t) => {
  const dir = await folder(t);
  // A folder where the file should be.
  await mkdir(join(dir, "collab-locks.json"));
  const locks = new LockStore(join(dir, "collab-locks.json"));
  for (const run of [() => locks.list("p1"), () => locks.take("p1", "a.tscn", "Dana")]) {
    await assert.rejects(run, (e: Error) => !e.message.includes(dir));
  }
});

/** What one run of the rooms answers, without the times and the opaque ids. */
async function roomScript(holder: SceneHolder) {
  const out: unknown[] = [];
  const room = "0123456789abcdef0123456789abcdef";
  const beat = async (member: string, extra: { guest?: "read" | "edit"; camera?: unknown; selection?: unknown; since?: number } = {}) => {
    const { guest, since, ...data } = extra;
    out.push(await holder.beat({ room, member, name: `${member} 😀 ${"n".repeat(70)}`, data, guest, since }));
  };
  const edit = async (member: string, ask: { grab?: string; ops?: unknown; drag?: boolean; release?: true | string[] }) => out.push(await holder.edit(room, member, { drag: false, ...ask }));
  await beat("g:1", { guest: "edit" });
  out.push(await holder.open([room]));
  await edit("pc:1", { ops: [] });
  await beat("pc:1", { camera: { p: [0.1, 2e7, -3], t: [0, 0, 0], fov: 500 }, selection: ["a", 3, "x".repeat(400)] });
  await beat("g:1", { guest: "read", camera: { p: [1, 2], t: [0, 0, 0], fov: 60 }, selection: ["a"] });
  await beat("d2:1", { since: 0 });
  const ops = [{ object: "Crate", property: "position", value: [1.5, -0, 3] }, { object: "Crate", property: "bad name", value: 1 }, { object: "Door", property: "open", value: true }, null, { object: "Door", property: "label", value: "x".repeat(501) }, { object: "Door", property: "deep", value: [[1]] }];
  await edit("d2:1", { ops, drag: true });
  await edit("pc:1", { ops });
  await edit("pc:1", { grab: "Crate" });
  await edit("pc:1", { grab: "" });
  await edit("pc:1", { grab: "Lamp" });
  await edit("g:1", { ops });
  await edit("d2:1", { release: ["Crate"] });
  await edit("pc:1", { ops: Array.from({ length: 60 }, (_, i) => ({ object: "Lamp", property: "energy", value: i })), release: true });
  await edit("pc:1", { ops: "none" });
  await beat("d2:1", { since: 1 });
  await holder.leave(room, "d2:1");
  out.push(await holder.open([room, "f".repeat(32)]));
  for (let i = 2; i < 9; i++) await beat(`g${i}:1`, { guest: "edit" });
  for (let i = 3; i < 10; i++) await beat(`pc:${i}`);
  await holder.kick("g");
  await holder.kick("pc");
  await beat("g2:1", { guest: "edit" });
  return JSON.parse(JSON.stringify(out, (key, v: unknown) => (key === "at" || key === "expiresAt" ? 0 : key === "id" ? "" : v))) as unknown;
}

test("the app and kesherd hold the rooms of a scene the same way", { skip: !BIN }, async (t) => {
  const [app, theirs] = [await folder(t), await folder(t)];
  const k = await kesherd(t, theirs);
  const mine = await roomScript(new SceneHolder(app));
  assert.deepEqual(await roomScript(new SceneHolder(theirs, k.options)), mine);
  assert.ok(k.asked() > 30, `kesherd held the rooms (${k.asked()})`);
});

/** Who asks: a stranger and three guests from another address, and the owner on this computer. */
const WHO = ["stranger", "editor", "reader", "elsewhere", "owner"] as const;
const DEVICES = [
  { id: "d1", name: "Dana (guest)", scope: "project:p1:edit", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "d2", name: "Dana (guest)", scope: "project:p1:read", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "d3", name: "Noa (guest)", scope: "project:p2:edit", createdAt: "2026-01-01T00:00:00.000Z" },
];
const KEYS: Record<string, (typeof DEVICES)[number]> = { editor: DEVICES[0]!, reader: DEVICES[1]!, elsewhere: DEVICES[2]! };

/** The app's auth hook with the routes over the three files. */
async function matrixApp(dir: string, k?: { url: string }) {
  const app = Fastify();
  registerRemoteAuth(app, () => "secret-token-123", {}, undefined, {
    find: (key) => KEYS[String(key).replace(/^kd_/, "")],
    seen: () => undefined,
    devicesOnly: () => false,
    idleDays: () => 0,
  });
  const s = {
    paths: { root: dir },
    config: { remote: { devices: DEVICES, guestDailyLimit: 5, guestNightAlert: false, guestBanned: [] }, ...(k ? { kesherd: { enabled: true, url: k.url, token: TOKEN } } : {}) },
    library: { getProject: (id: string) => (id === "p1" || id === "p2" ? { id, name: id } : undefined), summary: () => undefined },
    conversations: {},
    notifier: { send: async () => undefined },
    plugins: { ui: () => ({ pages: [] }) },
  } as unknown as KesherServices;
  await guestRoutes(app, s);
  await roomRoutes(app, s.sceneRooms!);
  const shares = new ShareStore(join(dir, "shares.json"));
  await shareRoutes(app, shares, async () => undefined);
  await sharedChatRoutes(app, s, shares);
  await app.ready();
  return app;
}

/** The status each of {@link WHO} gets, in that order. */
const MATRIX: Array<[method: "GET" | "POST" | "DELETE", url: string, statuses: number[], body?: object]> = [
  ["GET", "/api/guest/locks", [401, 200, 200, 200, 403]],
  ["POST", "/api/guest/locks/take", [401, 200, 403, 200, 403], { key: "a.tscn" }],
  // A release frees only the caller's own lock (checked below).
  ["POST", "/api/guest/locks/release", [401, 200, 200, 200, 403], { key: "none.tscn" }],
  ["GET", "/api/projects/p1/locks", [401, 403, 403, 403, 200]],
  ["POST", "/api/projects/p1/locks/take", [401, 403, 403, 403, 200], { key: "b.tscn" }],
  ["POST", "/api/projects/p1/locks/release", [401, 403, 403, 403, 200], { key: "b.tscn" }],
  ["GET", "/api/%70rojects/p1/locks", [401, 403, 403, 403, 200]],
  ["POST", "/api/projects/p1/invites", [401, 403, 403, 403, 200], { role: "read" }],
  ["GET", "/api/projects/p1/guests", [401, 403, 403, 403, 200]],
  ["DELETE", "/api/projects/p1/invites/none", [401, 403, 403, 403, 404]],
  ["GET", "/api/shares", [401, 403, 403, 403, 200]],
  ["DELETE", "/api/shares/none", [401, 403, 403, 403, 404]],
  // The rooms of an open scene: the owner's routes, and the guests' own.
  ["POST", "/api/rooms/beat", [401, 403, 403, 403, 200], { room: "r", tab: "1" }],
  ["POST", "/api/rooms/edit", [401, 403, 403, 403, 200], { room: "r", tab: "1", ops: [] }],
  ["POST", "/api/rooms/leave", [401, 403, 403, 403, 200], { room: "r", tab: "1" }],
  ["POST", "/api/%72ooms/beat", [401, 403, 403, 403, 200], { room: "r", tab: "1" }],
  // No project here shares a folder, so a guest has no scene to beat in.
  ["POST", "/api/guest/rooms/beat", [401, 404, 404, 404, 403], { tab: "1", engine: "godot", project: ".", scene: "res://a.tscn" }],
  ["POST", "/api/guest/rooms/leave", [401, 200, 200, 200, 403], { tab: "1" }],
  // A guest's scene reads (none here shares a folder), however the path is written.
  ["GET", "/api/guest/scenes", [401, 200, 200, 200, 403]],
  ["GET", "/api/guest/scene?engine=godot&project=.&scene=res://a.tscn", [401, 404, 404, 404, 403]],
  ["GET", "/api/%67uest/scene/asset?engine=godot&project=.&scene=res://a.tscn&path=a.png", [401, 404, 404, 404, 403]],
  ["GET", "/api/guest/scene?engine=godot&project=.&project=.&scene=res://a.tscn", [401, 400, 400, 400, 403]],
  // A shared chat's live view, typing and reply (no such chat here), and the owner's side of typing.
  ["GET", "/api/guest/chats/c1/live", [401, 404, 404, 404, 403]],
  ["POST", "/api/guest/chats/c1/typing", [401, 404, 404, 404, 403], {}],
  ["POST", "/api/guest/chats/c1/reply", [401, 404, 404, 404, 403], { text: "hi" }],
  ["POST", "/api/conversations/c1/typing", [401, 403, 403, 403, 404]],
  ["GET", "/api/guest/../conversations/c1/share/room", [401, 403, 403, 403, 404]],
  // kesherd's own routes are not the app's: no key opens them here.
  ["POST", "/store/rooms", [404, 404, 404, 404, 404], { op: "kick", device: "d1" }],
  ["POST", "/store/locks", [404, 404, 404, 404, 404], { op: "releaseAll", owner: "Owner" }],
  ["POST", "/store/invites", [404, 404, 404, 404, 404], { op: "cancel", id: "x" }],
  ["POST", "/store/shares", [404, 404, 404, 404, 404], { op: "revoke", id: "x" }],
  ["POST", "/store/typing", [404, 404, 404, 404, 404], { op: "read", chat: "c1" }],
  ["GET", "/store/guest/godot/scene?project=/&scene=a.tscn", [404, 404, 404, 404, 404]],
  ["GET", "/store/guest/godot/asset?project=/&path=a.png", [404, 404, 404, 404, 404]],
  ["GET", "/store/guest/unity/scene?project=/&scene=a.unity", [404, 404, 404, 404, 404]],
  ["GET", "/store/guest/unity/asset?project=/&path=a.png", [404, 404, 404, 404, 404]],
];

/** `net` gives each run its own addresses: the auth hook counts wrong keys for an address across apps. */
async function matrix(dir: string, net: number, k?: { url: string }) {
  const app = await matrixApp(dir, k);
  // A new address each time: the hook stops one address that keeps coming without a key.
  let strangers = 0;
  const call = (who: (typeof WHO)[number], method: "GET" | "POST" | "DELETE", url: string, body?: object) =>
    app.inject({
      method,
      url,
      ...(who === "owner" ? { headers: { host: "127.0.0.1:7420" } } : { remoteAddress: `203.0.${net}.${who === "stranger" ? 100 + (strangers++ % 100) : 9}`, headers: { host: "kesher.example", ...(who === "stranger" ? {} : { authorization: `Bearer kd_${who}` }) } }),
      ...(body ? { payload: body } : {}),
    });
  for (const [method, url, statuses, body] of MATRIX) {
    const got: number[] = [];
    for (const who of WHO) got.push((await call(who, method, url, body)).statusCode);
    assert.deepEqual(got, statuses, `${method} ${url}`);
  }
  // Two guests of one name are two holders, a guest of another project sees only that project, and no id is shown.
  const taken = await call("editor", "POST", "/api/guest/locks/take", { key: "c.tscn" });
  assert.equal(taken.statusCode, 200);
  assert.equal((await call("reader", "POST", "/api/guest/locks/release", { key: "c.tscn" })).json().released, false);
  const seen = await call("reader", "GET", "/api/guest/locks");
  assert.ok(seen.json().locks.some((l: { key: string }) => l.key === "c.tscn"));
  for (const r of [taken, seen]) assert.ok(!r.body.includes("holder") && !r.body.includes('"d1"'), r.body);
  assert.ok(!(await call("elsewhere", "GET", "/api/guest/locks")).body.includes("c.tscn"));
  // An invite link needs no key and gives nothing for a token nobody made.
  assert.equal((await call("stranger", "GET", `/api/join/${"x".repeat(43)}`)).statusCode, 404);
  await app.close();
}

test("who may reach the routes over the shared files", async (t) => {
  await matrix(await folder(t), 110);
});

test("the same with kesherd making the changes, which no guest key opens", { skip: !BIN }, async (t) => {
  const dir = await folder(t);
  const k = await kesherd(t, dir);
  // The routes take the token from the environment: without it they would never ask kesherd.
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
  });
  await matrix(dir, 120, k);
  assert.match(await readFile(join(dir, "collab-locks.json"), "utf8"), /c\.tscn/);
  for (const path of ["/store/locks", "/store/invites", "/store/shares", "/store/rooms", "/store/typing", "/store/guest/godot/scene", "/store/guest/unity/asset"]) {
    for (const authorization of ["", "Bearer kd_editor", "Bearer secret-token-123"]) {
      const r = await fetch(`${k.url}${path}`, { method: path.startsWith("/store/guest/") ? "GET" : "POST", headers: { authorization, "x-kesher-data": encodeURIComponent(dir), "content-type": "application/json" }, ...(path.startsWith("/store/guest/") ? {} : { body: "{}" }) });
      assert.equal(r.status, 401, `${path} ${authorization}`);
    }
  }
});
