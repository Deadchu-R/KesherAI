/**
 * DH3.1 (docs/RUST_TASKS.md): a recording of the guest routes, share links, shared chats, scene rooms and locks: what a
 * guest of one project is answered and refused, and what the owner is told, as the TypeScript does it today. A real
 * server on temporary folders, asked in process; an echo model made here; made-up names and files.
 *
 * Writes `guest-routes.jsonl`; `packages/core/src/guests.scenarios.test.ts` holds it to the TypeScript. (`guests.ts`
 * here is the library's own recording.) One line per part, one step per request.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/guest-routes.ts`.
 *
 * Host calls (what a port of these routes must be given):
 * - The clock (invite and share ends, rate windows, locks); random tokens, keys and ids.
 * - The config's devices, bans and limits, and saving them; the invite, share, room and lock files (or kesherd's).
 * - The project and its folder; `realpath`; the chats (list, open, create, send) and the model behind them.
 * - The owner's notifier; the request's address and device key.
 * - Google's sign-in (not part of this recording).
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "../../../packages/core/src/server.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

/** An echo model, so a chat has an answer without any real one. */
const ECHO = `export default { activate(ctx) { ctx.registerProviderFactory({ type: "echo", displayName: "Echo", categories: ["chat"],
  create: (config) => ({ id: config.id, name: "Echo", location: "local", capabilities: { chat: true }, checkHealth: async () => true,
    listModels: async () => [{ id: config.id + "/echo-1", providerId: config.id, providerModelId: "echo-1", name: "Echo 1", category: "chat", location: "local" }],
    chat: async function* (request) { const last = [...request.messages].reverse().find((m) => m.role === "user"); yield { type: "delta", text: "Echo: " + (last?.content ?? "").split("\\n").at(-1) }; yield { type: "done" }; } }) }); } };
`;

/** The recording's clock: moved by hand, so ends and rate windows fall where the steps say. */
const realNow = Date.now;
let now = realNow();

let root = "";
let made = 0;

async function world() {
  const dir = join(root, String(++made));
  const plugins = join(dir, "plugins");
  await mkdir(join(plugins, "echo-mod"), { recursive: true });
  await writeFile(join(plugins, "echo-mod", "kesher-plugin.json"), JSON.stringify({ id: "echo-mod", name: "Echo", version: "0.0.0", description: "An echo model.", main: "index.mjs", kesher: { apiVersion: 1 }, permissions: [] }));
  await writeFile(join(plugins, "echo-mod", "index.mjs"), ECHO);
  const ws = join(dir, "example");
  await mkdir(join(ws, "game", "art"), { recursive: true });
  await writeFile(join(ws, ".env"), "PRIVATE=made-up");
  await writeFile(join(ws, "game", "project.godot"), "config_version=5\n");
  await writeFile(join(ws, "game", "a.tscn"), '[gd_scene format=3]\n\n[node name="Root" type="Node3D"]\n');
  await writeFile(join(ws, "game", "art", "p.png"), "picture");
  await writeFile(join(ws, "game", "server.pem"), "made-up");
  const server = await createKesherServer({ dataDir: join(dir, "data"), autodetect: false, pluginRoots: [plugins] });
  const s = server.services;
  const told: Obj[] = [];
  s.notifier.send = (async (n: { title: string; body: string }) => void told.push({ title: n.title, body: n.body })) as unknown as typeof s.notifier.send;

  /** What is new in every run (ids, tokens, keys, rooms) gets a name in the order it first appears; times are "TIME". */
  const names = new Map<string, string>();
  const real = new Map<string, string>();
  const count: Record<string, number> = {};
  const name = (kind: string, value: string) => {
    let n = names.get(value);
    if (!n) {
      n = `${kind}${(count[kind] = (count[kind] ?? 0) + 1)}`;
      names.set(value, n);
      real.set(n, value);
    }
    return n;
  };
  const text = (v: string) =>
    // A temporary folder's name never reaches the recording; its parts are joined with "/".
    (v.includes(root) ? v.replaceAll(root, "ROOT").replaceAll("\\", "/") : v)
      // A guest's tag in a shared chat comes from their device's random id.
      .replace(/#[0-9a-f]{4}\b/g, (t) => name("TAG", t))
      .replace(/kd_[\w-]{43}/g, (k) => name("KEY", k))
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (i) => name("ID", i))
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "TIME");
  const clean = (v: unknown, key = ""): unknown => {
    if (Array.isArray(v)) return v.map((x) => clean(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), clean(x, k)]));
    if (typeof v === "number" && v > 1_000_000_000_000) return "TIME";
    if (typeof v !== "string") return v;
    if (key === "token") return name("TOKEN", v);
    if (key === "room") return name("ROOM", v);
    if (key === "filesKey") return "FILESKEY";
    if (key === "id" && /^[0-9a-f]{12}$/.test(v)) return name("SID", v);
    if (key === "id" && /^[0-9a-f]{16}$/.test(v)) return name("MEMBER", v);
    if (key === "path" && v.startsWith("/s/")) return `/s/${name("SHARE", v.slice(3))}`;
    return text(v);
  };
  const fill = (v: string) => v.replace(/\b(ID|SID|KEY|TOKEN|ROOM|SHARE)\d+\b/g, (n) => real.get(n) ?? n);

  const steps: Obj[] = [];
  /** Asks as the owner at the computer, or as `as` (a key's name) from the network. */
  const send = async (why: string, method: "GET" | "POST" | "PUT" | "DELETE", url: string, opts: { as?: string; away?: boolean; body?: Obj; show?: "status" | "page" } = {}) => {
    now += 1;
    const away = opts.as !== undefined || opts.away;
    const headers = { host: away ? "pc:7423" : "localhost:7423", ...(opts.as ? { authorization: `Bearer ${fill(opts.as)}` } : {}) };
    const res = await server.app.inject({ method, url: fill(url), remoteAddress: away ? "192.168.1.30" : "127.0.0.1", headers, ...(opts.body ? { payload: JSON.parse(fill(JSON.stringify(opts.body))) as Obj } : {}) });
    await new Promise((r) => setTimeout(r, 10));
    const json = String(res.headers["content-type"]).includes("json");
    const reply = opts.show === "status" ? undefined : opts.show === "page" ? { shows: ["a question in the project", "a second question", "PRIVATE=made-up"].filter((t) => res.body.includes(t)) } : json ? (res.json() as Obj) : { type: res.headers["content-type"], length: res.rawPayload.length };
    const heard = told.splice(0);
    steps.push({ why, method, url, ...(opts.as ? { as: opts.as } : opts.away ? { as: "no key" } : {}), ...(opts.body ? { body: clean(opts.body) } : {}), status: res.statusCode, ...(reply ? { reply: clean(reply) } : {}), ...(heard.length ? { told: clean(heard) } : {}) });
    return clean(json ? res.json() : {}) as Obj;
  };
  /** Waits for a chat's answer to end. */
  const settle = async (id: string) => {
    const opened = await s.conversations.open(fill(id));
    for (let i = 0; i < 600 && opened!.session.busy; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 20));
  };

  await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "echo", type: "echo" } });
  s.config.activeModels.chat = "echo/echo-1";
  const project = (await send("the project", "POST", "/api/projects", { body: { name: "Example", workspace: ws }, show: "status" })).id as string;
  const other = (await send("another project", "POST", "/api/projects", { body: { name: "Other" }, show: "status" })).id as string;
  const chat = async (projectId: string, say: string) => {
    const id = (await send("the owner's chat", "POST", "/api/conversations", { body: { kind: "chat", projectId }, show: "status" })).id as string;
    await send("the owner asks", "POST", `/api/conversations/${id}/messages`, { body: { text: say }, show: "status" });
    await settle(id);
    return id;
  };
  /** An invite and a guest who accepts it: the key's name. */
  const guest = async (who: string, role: "read" | "edit") => {
    const token = (await send(`an invite (${role})`, "POST", `/api/projects/${project}/invites`, { body: { role, hours: 24 } })).token as string;
    return (await send(`${who} joins`, "POST", `/api/join/${token}`, { away: true, body: { name: who } })).key as string;
  };
  return { server, s, ws, project, other, chat, guest, send, settle, steps, done: async (part: string) => (await server.close(), { part, steps }) };
}

async function invites(): Promise<Obj> {
  const w = await world();
  const { send, project } = w;
  const at = `/api/projects/${project}`;
  await send("an invite for no project", "POST", "/api/projects/none/invites", { body: { role: "read", hours: 1 } });
  await send("a role that is none", "POST", `${at}/invites`, { body: { role: "own", hours: 1 } });
  for (const hours of [0, 169]) await send(`${hours} hours`, "POST", `${at}/invites`, { body: { role: "read", hours } });
  await send("an email invite before Google is set up", "POST", `${at}/invites`, { body: { role: "read", email: "a@example.com" } });
  await send("a Google client that is not one", "PUT", "/api/guests/google", { body: { clientId: "x", clientSecret: "y" } });
  await send("a Google client", "PUT", "/api/guests/google", { body: { clientId: "made-up.apps.googleusercontent.com", clientSecret: "made-up-secret-0001" } });
  await send("not an email address", "POST", `${at}/invites`, { body: { role: "read", email: "example" } });
  const mail = (await send("an email invite", "POST", `${at}/invites`, { body: { role: "read", email: "Someone@Example.com" } })).token as string;
  await send("what it is for: the address is half hidden", "GET", `/api/join/${mail}`, { away: true });
  await send("a name alone does not accept it", "POST", `/api/join/${mail}`, { away: true, body: { name: "Dana" } });
  await send("no sign-in was started", "POST", `/api/join/${mail}/google`, { away: true, body: { op: "check" } });
  await send("an invite from the network with no key", "POST", `${at}/invites`, { away: true, body: { role: "edit", hours: 1 } });

  const token = (await send("an invite", "POST", `${at}/invites`, { body: { role: "read", hours: 1 } })).token as string;
  await send("what it is for", "GET", `/api/join/${token}`, { away: true });
  await send("a token nobody made", "GET", `/api/join/${"a".repeat(43)}`, { away: true });
  await send("no name", "POST", `/api/join/${token}`, { away: true, body: { name: "<>" } });
  await send("a name that reads as the owner", "POST", `/api/join/${token}`, { away: true, body: { name: "the Owner" } });
  const dana = (await send("joined", "POST", `/api/join/${token}`, { away: true, body: { name: "Dana <b>" } })).key as string;
  await send("the link works once", "POST", `/api/join/${token}`, { away: true, body: { name: "Noa" } });
  await w.guest("Dana b", "edit");

  const late = (await send("an invite for one hour", "POST", `${at}/invites`, { body: { role: "read", hours: 1 } })).token as string;
  now += 3_600_000;
  await send("after the hour", "GET", `/api/join/${late}`, { away: true });
  await send("and it cannot be used", "POST", `/api/join/${late}`, { away: true, body: { name: "Late" } });
  const cancelled = (await send("another", "POST", `${at}/invites`, { body: { role: "read", hours: 1 } })).token as string;
  const list = (await send("who has access", "GET", `${at}/guests`)) as { invites: Array<{ id: string }> };
  await send("cancelled", "DELETE", `${at}/invites/${list.invites[0]!.id}`);
  await send("twice", "DELETE", `${at}/invites/${list.invites[0]!.id}`);
  await send("the cancelled link", "GET", `/api/join/${cancelled}`, { away: true });
  await send("the guest cannot invite", "POST", `${at}/invites`, { as: dana, body: { role: "edit", hours: 1 } });
  await send("a limit that is none", "PUT", "/api/guests/settings", { body: { dailyLimit: 0 } });
  return w.done("invites");
}

async function chats(): Promise<Obj> {
  const w = await world();
  const { send, project, other } = w;
  const mine = await w.chat(project, "a question in the project");
  const elsewhere = await w.chat(other, "a question elsewhere");
  const reader = await w.guest("Reader", "read");
  const editor = await w.guest("Editor", "edit");
  await send("who am I", "GET", "/api/guest/me", { as: reader });
  await send("the project's chats", "GET", "/api/guest/chats", { as: reader });
  await send("one of them", "GET", `/api/guest/chats/${mine}`, { as: reader });
  await send("another project's chat", "GET", `/api/guest/chats/${elsewhere}`, { as: reader });
  await send("the owner does not use the guest routes", "GET", "/api/guest/me");
  for (const url of ["/api/projects", `/api/conversations/${mine}`, "/api/settings", "/api/guest/../projects", "/api/guest/%2e%2e/projects", "/v1/models"]) await send("outside the guest routes", "GET", url, { as: reader });
  await send("a reader starts no chat", "POST", "/api/guest/chats", { as: reader });
  await send("nor writes", "POST", `/api/guest/chats/${mine}/messages`, { as: reader, body: { text: "hi" } });
  const own = (await send("an editor's own chat", "POST", "/api/guest/chats", { as: editor })).id as string;
  await send("not in the owner's chat", "POST", `/api/guest/chats/${mine}/messages`, { as: editor, body: { text: "hi" } });
  await send("nothing to say", "POST", `/api/guest/chats/${own}/messages`, { as: editor, body: { text: "  " } });
  await send("two answers a day", "PUT", "/api/guests/settings", { body: { dailyLimit: 2 } });
  for (const n of [1, 2, 3]) {
    await send(`message ${n}`, "POST", `/api/guest/chats/${own}/messages`, { as: editor, body: { text: `hello ${n}` } });
    await w.settle(own);
  }
  await send("reading its own chat", "GET", `/api/guest/chats/${own}`, { as: editor });
  await send("a reader does not write there", "POST", `/api/guest/chats/${own}/messages`, { as: reader, body: { text: "hi" } });
  for (let i = 2; i <= 6; i++) await send(`new chat ${i} within a minute`, "POST", "/api/guest/chats", { as: editor, show: "status" });
  now += 60_000;
  await send("a minute later", "POST", "/api/guest/chats", { as: editor, show: "status" });
  return w.done("chats");
}

async function shares(): Promise<Obj> {
  const w = await world();
  const { send, project } = w;
  const mine = await w.chat(project, "a question in the project");
  const loose = (await send("a chat in no project", "POST", "/api/conversations", { body: { kind: "chat" }, show: "status" })).id as string;
  await send("share a chat that is not there", "POST", "/api/conversations/none/share", { body: {} });
  const share = (await send("shared", "POST", `/api/conversations/${mine}/share`, { body: { days: 1 } })).share as { path: string; id: string };
  await send("anyone with the link reads it", "GET", share.path, { away: true, show: "page" });
  await send("a link nobody made", "GET", `/s/${"a".repeat(43)}`, { away: true, show: "status" });
  await send("the list is not for the network", "GET", "/api/shares", { away: true });
  const reader = await w.guest("Reader", "read");
  const editor = await w.guest("Editor", "edit");
  await send("replies are off: a guest watches", "GET", `/api/guest/chats/${mine}/live`, { as: editor });
  await send("no reply yet", "POST", `/api/guest/chats/${mine}/reply`, { as: editor, body: { text: "may I" } });
  await send("replies for a chat in no project", "PUT", `/api/conversations/${loose}/share/replies`, { body: { on: true } });
  await send("a pace that is not offered", "PUT", `/api/conversations/${mine}/share/replies`, { body: { on: true, hours: 1, perMinute: 1 } });
  await send("replies on, two a minute", "PUT", `/api/conversations/${mine}/share/replies`, { body: { on: true, hours: 1, perMinute: 2 } });
  await send("a reader still watches", "POST", `/api/guest/chats/${mine}/reply`, { as: reader, body: { text: "me too" } });
  await send("an editor replies", "POST", `/api/guest/chats/${mine}/reply`, { as: editor, body: { text: "a second question" } });
  await w.settle(mine);
  await send("a second reply", "POST", `/api/guest/chats/${mine}/reply`, { as: editor, body: { text: "and another" } });
  await w.settle(mine);
  await send("a third within the minute", "POST", `/api/guest/chats/${mine}/reply`, { as: editor, body: { text: "again" } });
  await send("nothing to say", "POST", `/api/guest/chats/${mine}/reply`, { as: editor, body: { text: " " } });
  const room = (await send("the room", "GET", `/api/conversations/${mine}/share/room`)) as { guests: Array<{ id: string; name: string }> };
  const muted = room.guests.find((g) => g.name === "Editor")!.id;
  now += 60_000;
  await send("muted", "POST", `/api/conversations/${mine}/share/mute`, { body: { guest: muted, muted: true } });
  await send("a muted guest", "POST", `/api/guest/chats/${mine}/reply`, { as: editor, body: { text: "again" } });
  await send("types nothing either", "POST", `/api/guest/chats/${mine}/typing`, { as: editor });
  await send("the link does not show the guest's later words", "GET", share.path, { away: true, show: "page" });
  await send("updated", "POST", `/api/conversations/${mine}/share`, { body: { days: 1 }, show: "status" });
  await send("now it does", "GET", share.path, { away: true, show: "page" });
  now += 2 * 86_400_000;
  await send("after its day", "GET", share.path, { away: true, show: "status" });
  const again = (await send("shared again", "POST", `/api/conversations/${mine}/share`, { body: { days: 7 } })).share as { path: string; id: string };
  await send("revoked", "DELETE", `/api/shares/${again.id}`);
  await send("revoked twice", "DELETE", `/api/shares/${again.id}`);
  await send("the revoked link", "GET", again.path, { away: true, show: "status" });
  return w.done("shares");
}

async function rooms(): Promise<Obj> {
  const w = await world();
  const { send, project, ws } = w;
  const reader = await w.guest("Reader", "read");
  const editor = await w.guest("Editor", "edit");
  const scene = { engine: "godot", project: "game", scene: "res://a.tscn" };
  const q = (more: Obj = {}) => new URLSearchParams({ ...scene, ...more } as Record<string, string>).toString();
  await send("the scenes: none open", "GET", "/api/guest/scenes", { as: editor });
  await send("a scene nobody has open", "POST", "/api/guest/rooms/beat", { as: editor, body: { ...scene, tab: "t1" } });
  now += 1000;
  const key = `godot|${join(ws, "game")}|res://a.tscn`;
  const owner = await w.server.app.inject({ method: "POST", url: "/api/rooms/beat", payload: { room: key, tab: "o1" } });
  w.steps.push({ why: "the owner opens it", status: owner.statusCode });
  await send("a guest joins", "POST", "/api/guest/rooms/beat", { as: editor, body: { ...scene, tab: "t1", selection: ["Root"] } });
  await send("a second beat in the second", "POST", "/api/guest/rooms/beat", { as: editor, body: { ...scene, tab: "t1" } });
  await send("a third is too many", "POST", "/api/guest/rooms/beat", { as: editor, body: { ...scene, tab: "t1" } });
  now += 1000;
  await send("a beat with no tab", "POST", "/api/guest/rooms/beat", { as: editor, body: scene });
  await send("leaves", "POST", "/api/guest/rooms/leave", { as: editor, body: { ...scene, tab: "t1" } });
  await send("no write route for a guest", "POST", "/api/rooms/edit", { as: editor, body: { room: key, tab: "t1", ops: [] } });
  await send("the scene", "GET", `/api/guest/scene?${q()}`, { as: reader, show: "status" });
  await send("a picture it shows", "GET", `/api/guest/scene/asset?${q({ path: "res://art/p.png" })}`, { as: reader });
  for (const path of ["res://server.pem", "res://../.env", "res://art/../../.env", "res://server.pem::$DATA"]) await send("a private file", "GET", `/api/guest/scene/asset?${q({ path })}`, { as: reader });
  for (const dir of ["..", "../example", "/", ".", "none"]) await send(`the project "${dir}"`, "GET", `/api/guest/scene?${q({ project: dir })}`, { as: reader });
  await send("an engine that is none", "GET", `/api/guest/scene?${q({ engine: "other" })}`, { as: reader });
  await send("a project said twice", "GET", `/api/guest/scene?${q()}&project=game`, { as: reader });

  const lock = { key: "game/a.tscn" };
  await send("a reader takes no lock", "POST", "/api/guest/locks/take", { as: reader, body: lock });
  await send("an editor takes it", "POST", "/api/guest/locks/take", { as: editor, body: lock });
  const second = await w.guest("Second", "edit");
  await send("held", "POST", "/api/guest/locks/take", { as: second, body: lock });
  await send("not theirs to release", "POST", "/api/guest/locks/release", { as: second, body: lock });
  await send("the locks", "GET", "/api/guest/locks", { as: reader });
  await send("the owner takes over", "POST", `/api/projects/${project}/locks/take`, { body: lock });
  await send("and releases", "POST", `/api/projects/${project}/locks/release`, { body: lock });
  await send("taken again", "POST", "/api/guest/locks/take", { as: editor, body: lock });

  const people = (await send("who has access", "GET", `/api/projects/${project}/guests`)) as { people: Array<{ id: string; name: string }> };
  const id = (who: string) => people.people.find((p) => p.name === `${who} (guest)`)!.id;
  await send("removing a guest of another project", "DELETE", `/api/projects/${w.other}/guests/${id("Editor")}`);
  await send("removed", "DELETE", `/api/projects/${project}/guests/${id("Editor")}`);
  await send("the key stops at once", "GET", "/api/guest/me", { as: editor });
  await send("and the lock is gone", "GET", "/api/guest/locks", { as: reader });
  await send("banned", "POST", `/api/projects/${project}/guests/${id("Second")}/ban`);
  await send("that key too", "GET", "/api/guest/me", { as: second });
  return w.done("rooms");
}

async function main(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "guest-scenarios-"));
  Date.now = () => now;
  const lines: Obj[] = [];
  try {
    for (const part of [invites, chats, shares, rooms]) lines.push(await part());
  } finally {
    Date.now = realNow;
  }
  writeGolden("guest-routes", lines);
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
await main();
process.exit(0);
