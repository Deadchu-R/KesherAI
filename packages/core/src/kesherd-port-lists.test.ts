/** The identity check of the lists and totals moved to kesherd (the usage totals, and the ones below). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import Fastify, { type FastifyInstance } from "fastify";
import { Checkpoints } from "./checkpoints.js";
import { askKesherdFor } from "./kesherd-port.js";
import { searchGameProject, type GameSearch } from "./game-index.js";
import { Journal } from "./journal.js";
import { Library } from "./library.js";
import { bankRoutes } from "./routes/bank.js";
import { chatReportRoutes } from "./routes/chat-reports.js";
import { checkpointRoutes } from "./routes/checkpoints.js";
import { coachRoutes } from "./routes/coach.js";
import { gameSourceRoutes } from "./routes/game-source.js";
import { journalRoutes } from "./routes/journal.js";
import { projectAssetRoutes } from "./routes/project-assets.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A data folder, a running kesherd, and two apps over the same files: without kesherd, and with it. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-lists "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [...["My Game משחק", "chat-reports", "checkpoints", "game משחק", "godot", "journal", "library", "many", "one", "ue משחק", "ue"].map((n) => join(dir, n)), join(import.meta.dirname, "../../../apps/kesherd/crates/kesher-core/src/unity/golden")])) }, stdio: "ignore" });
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
  /** Settings for an app that does not ask kesherd (`false`), or asks this one. */
  const kesherd = (enabled: boolean) => ({ config: { kesherd: { enabled } }, kesherd: { target: () => ({ url, token: TOKEN }) } });
  const app = () => {
    const a = Fastify();
    apps.push(a);
    return a;
  };
  return { dir, app, kesherd };
}

/** What both apps answer to the same requests. */
async function same(here: FastifyInstance, there: FastifyInstance, ...urls: string[]): Promise<void> {
  for (const url of urls) {
    const a = await here.inject({ url });
    const b = await there.inject({ url });
    assert.equal(b.statusCode, a.statusCode, `${url}: ${b.body}`);
    assert.equal(b.body, a.body, url);
  }
}

test("the usage totals: kesherd's answer equals the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const chats = join(dir, "library", "conversations");
  await mkdir(chats, { recursive: true });
  const at = new Date(Date.now() - 3600_000).toISOString();
  const events = (n: number) => [
    { type: "note", text: "before any request", at },
    { type: "user", text: `שאלה ${n} ${"x".repeat(500)}`, at },
    { type: "usage", role: "main", modelId: "local/a", input: 100 * n, output: 7, estimated: false, cached: 40, tools: ["read_file", "run_command"], at },
    { type: "tool_result", name: "run_command", ok: false, at },
    { type: "note", text: "KesherAI asked the model to go on", at },
    { type: "usage", role: "reviewer", modelId: "cloud/b", input: 30, output: 3, estimated: true, tools: [], at },
    { type: "teammate", role: "reviewer", approved: false, at },
    { type: "helper_usage", calls: 2, input: 50, output: 5, cached: 10, estimated: false, kind: "research", model: "a", at },
    { type: "helper_usage", calls: 1, input: 9, output: 1, cached: 0, estimated: true, kind: "build", agent: "מתקן", model: "b", at },
    { type: "helper_usage", calls: 0, input: 1, output: 1, cached: 0, estimated: false, kind: "lookup", model: "b", at },
    { type: "distill", step: "distilled", chars: 900, kept: 100, at },
    { type: "distill", step: "restored", at },
    { type: "usage", role: "main", modelId: "local/a", input: 3, output: 2, estimated: false, cached: 8, tools: [], at: "2020-01-02T00:00:00.000Z" },
    { type: "user", text: "again", at: "2020-01-02T00:00:00.000Z" },
  ];
  // Twelve chats with equal token counts in pairs, one gzipped, one with half an emoji nowhere the answer shows it.
  for (let i = 0; i < 12; i++) {
    const chat = { id: `chat-${i}`, title: `צ'אט ${i}`, createdAt: at, updatedAt: `2026-01-${String(10 + i)}T00:00:00.000Z`, messages: [], events: [...events(1 + (i >> 1)), ...(i === 3 ? [{ type: "assistant", text: "cut \ud83d", at }] : [])] };
    const text = JSON.stringify(chat);
    await writeFile(join(chats, `chat-${i}.json`), i === 2 ? gzipSync(text) : text);
  }
  const library = new Library(join(dir, "library"), () => undefined);
  await library.load();
  const here = app();
  const there = app();
  const services = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, library }) as never;
  await coachRoutes(here, services(false));
  let reads = 0;
  const counted = { ...kesherd(true), paths: { root: dir }, library: { listConversations: () => library.listConversations(), getConversation: (id: string) => (reads++, library.getConversation(id)) } };
  await coachRoutes(there, counted as never);
  await same(here, there, "/api/usage");
  assert.equal(reads, 0, "kesherd answered");
  // A prompt cut through an emoji: left to the app.
  const odd = { id: "chat-odd", title: "odd", updatedAt: at, events: [{ type: "user", text: `${"y".repeat(159)}😀`, at }, { type: "usage", role: "main", modelId: "m", input: 1e6, output: 1, estimated: false, tools: [], at }] };
  await writeFile(join(chats, "chat-odd.json"), JSON.stringify(odd));
  await library.load();
  await same(here, there, "/api/usage");
  assert.ok(reads > 0, "the app answered");
});

/** Writes made-up files under a folder. */
async function files(root: string, entries: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(entries)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

test("the bank: kesherd's walk of the chats' folders gives the app's items", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  await files(join(dir, "one"), { "a.PNG": "1", "sub/שיר.mp3": "22", "sub/deep/m.glb": "333", "node_modules/x.png": "1", "note.txt": "1" });
  for (let i = 0; i < 405; i++) await files(join(dir, "many"), { [`p/${i}.jpg`]: "x" });
  const chats = [
    { id: "1", title: "one" },
    { id: "2", title: "many" },
    { id: "3", title: "gone" },
    { id: "4", title: "one", kind: "code" },
  ];
  const services = (on: boolean) => ({
    ...kesherd(on),
    paths: { root: dir },
    assets: { list: async () => [{ id: "x", mimeType: "image/png", size: 3, createdAt: "2026-01-01T00:00:00.000Z", meta: { prompt: "cat" } }] },
    library: { listConversations: () => chats },
    conversations: { workspaceOf: (c: { title: string }) => join(dir, c.title) },
  }) as never;
  const here = app();
  const there = app();
  await bankRoutes(here, services(false));
  await bankRoutes(there, services(true));
  await same(here, there, "/api/bank", "/api/bank?kind=image", "/api/bank?kind=model");
  assert.ok(await askKesherdFor("/api/bank", services(true), undefined, { method: "POST", body: { folders: [join(dir, "one")] } }), "kesherd walks");
});

/** A made-up Unreal package header whose export table names no class is skipped by both. */
test("a project's assets: kesherd's list equals the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const unity = join(dir, "My Game משחק");
  await files(unity, { "Assets/b.PNG": "1", "Assets/a/Hero.prefab": "22", "Assets/a/song.mp3": "333", "Assets/a/model.FBX": "1", "Assets/a/code.cs": "1", "Assets/Samples~/x.png": "1", "Assets/.hidden/y.png": "1", "Assets/Developers/z.png": "1", "Assets/שלום 10.tga": "1", "Assets/שלום 2.tga": "1" });
  const unreal = join(dir, "ue");
  await files(unreal, { "Content/Movies/intro.mp4": "123", "Content/bad.uasset": "not a package", "Content/__ExternalActors__/a.mp4": "1" });
  const found = [{ kind: "unity", name: "u", path: unity }, { kind: "unreal", name: "ue", path: unreal }];
  let asked = 0;
  const here = app();
  const there = app();
  const deps = { found: async () => found as never, dataDir: dir };
  await projectAssetRoutes(here, deps);
  const s = kesherd(true);
  await projectAssetRoutes(there, {
    ...deps,
    fast: async (url, folder) => {
      const text = await askKesherdFor(url, { ...s, paths: { root: dir } } as never, { "x-kesher-folder": folder });
      if (text !== undefined) asked++;
      return text;
    },
  });
  const list = (engine: string, path: string, kind: string) => `/api/project-assets/list?engine=${engine}&project=${encodeURIComponent(path)}&kind=${kind}`;
  await same(here, there, list("unity", unity, "model,image,audio,video"), list("unity", unity, "image"), list("unreal", unreal, "video,image"), list("unreal", unreal, "model"));
  assert.equal(asked, 4);
});

test("game source: kesherd's file list and definitions equal the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const unreal = join(dir, "ue משחק");
  await files(unreal, {
    "Source/G/Hero.h": "class G_API AHero : public AActor\n{\n  void Jump();\n};\n",
    "Source/G/Hero.cpp": "#include \"Hero.h\"\nvoid AHero::Jump()\n{\n}\n",
    "Source/G/b.cs": "public class Jump {}\n",
    "Source/G/a 10.CPP": "int x;",
    "Source/Intermediate/Gen.cpp": "class Jump {};",
    "Plugins/P/Source/p.inl": "struct FThing {};\n",
    "Content/hero.verse": "hero := class(creative_device):\n  Jump():void=\n",
    "Content/stray.cpp": "class Jump {};",
    "Config/DefaultGame.ini": "[x]\n",
    "Other/x.cpp": "class Jump {};",
  });
  const godot = join(dir, "godot");
  await files(godot, { "project.godot": "", "hero.gd": "class_name Hero\nfunc jump():\n  pass\n", "sub/s.gdshader": "void fragment() {}", ".godot/x.gd": "func jump():\n" });
  const s = kesherd(true);
  const services = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, unity: {} }) as never;
  const found = async (engine: unknown, path: unknown) => ({ kind: engine, name: "p", path }) as never;
  const here = app();
  const there = app();
  gameSourceRoutes(here, services(false), found);
  gameSourceRoutes(there, services(true), found);
  const q = (engine: string, path: string) => `engine=${engine}&project=${encodeURIComponent(path)}`;
  await same(
    here,
    there,
    `/api/games/source/files?${q("unreal", unreal)}`,
    `/api/games/source/files?${q("godot", godot)}`,
    `/api/games/source/definition?${q("unreal", unreal)}&name=Jump`,
    `/api/games/source/definition?${q("unreal", unreal)}&name=AHero::Jump`,
    `/api/games/source/definition?${q("godot", godot)}&name=jump`,
    `/api/games/source/definition?${q("godot", godot)}&name=Nothing`,
  );
  for (const url of [`/api/games/source/files?${q("unreal", unreal)}`, `/api/games/source/definition?${q("unreal", unreal)}&name=Jump`]) {
    assert.ok(await askKesherdFor(url, { ...s, paths: { root: dir } } as never, { "x-kesher-folder": unreal }), url);
  }
});

test("the journal's search of the chats: kesherd finds what the app finds", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const chats = join(dir, "library", "conversations");
  await mkdir(chats, { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  for (let i = 0; i < 40; i++) {
    const messages = [{ role: "user", content: `${"מילים ".repeat(i)}Ünïcode NEEDLE  \n\t ${i}` }, { role: "assistant", content: [{ type: "image" }] }, { role: "user" }, { role: "assistant", content: i % 2 ? "הבנתי את הבקשה 😀" : "ok" }];
    const chat = { id: `chat-${i}`, title: `שיחה ${i} İstanbul`, updatedAt: `2026-02-${String(1 + (i % 28)).padStart(2, "0")}T00:00:00.000Z`, createdAt: at, messages, events: [] };
    await writeFile(join(chats, `chat-${i}.json`), JSON.stringify(chat));
  }
  const library = new Library(join(dir, "library"), () => undefined);
  await library.load();
  let reads = 0;
  const counted = { listConversations: () => library.listConversations(), getConversation: (id: string) => (reads++, library.getConversation(id)) };
  const services = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, library: on ? counted : library, journal: { search: async () => [], phoneAllowed: async () => true } }) as never;
  const here = app();
  const there = app();
  await journalRoutes(here, services(false));
  await journalRoutes(there, services(true));
  const urls = ["needle", "NEEDLE הבנתי", "ünïcode 7", "istanbul needle", "שיחה 😀", "nothing"].map((q) => `/api/journal/search?q=${encodeURIComponent(q)}`);
  await same(here, there, ...urls);
  assert.equal(reads, 0, "kesherd answered");
});

test("a prefab from a project: kesherd's answer equals the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const golden = join(import.meta.dirname, "../../../apps/kesherd/crates/kesher-core/src/unity/golden");
  const s = kesherd(true);
  let asked = 0;
  const found = async () => [{ kind: "unity", name: "g", path: golden }] as never;
  const here = app();
  const there = app();
  await projectAssetRoutes(here, { found, dataDir: dir });
  await projectAssetRoutes(there, {
    found,
    dataDir: dir,
    fast: async (url, folder) => {
      const text = await askKesherdFor(url, { ...s, paths: { root: dir } } as never, { "x-kesher-folder": folder });
      if (text !== undefined) asked++;
      return text;
    },
  });
  const url = (path: string) => `/api/project-assets/prefab?project=${encodeURIComponent(golden)}&path=${encodeURIComponent(path)}`;
  await same(here, there, url("Assets/Prefabs/Lamp.prefab"), url("Assets/Bulb.prefab"));
  assert.equal(asked, 2);
  await same(here, there, url("Assets/none.prefab"), url("Assets/../x.prefab"));
});

test("a game project's search: kesherd's hits and counts equal the app's", { skip }, async (t) => {
  const { dir, kesherd } = await setup(t);
  const root = join(dir, "game משחק");
  await files(root, {
    "Assets/Scripts/HeroJump.cs": "public class HeroJump : MonoBehaviour {\n  public void Jump() {}\n  void jumpAgain() {}\n}\n",
    "Assets/Scripts/enemy.cs": "public class Enemy {}\n",
    "Assets/Scenes/JumpLevel.unity": "",
    "Assets/Prefabs/jump pad.prefab": "",
    "Assets/Art/jump 10.png": "",
    "Assets/Art/jump 2.png": "",
    "Assets/Art/קפיצה.png": "",
  });
  const s = { ...kesherd(true), paths: { root: dir } } as never;
  for (const [q, kind, limit] of [["jump", "", 80], ["", "", 80], ["jump", "code", 80], ["סצנה jump", "", 80], ["jump", "", 3], ["קפיצה", "", 20]] as const) {
    const url = `/api/games/search?q=${encodeURIComponent(q)}&limit=${limit}${kind ? `&kind=${kind}` : ""}`;
    const text = await askKesherdFor(url, s, { "x-kesher-folder": root });
    assert.ok(text, url);
    const found = JSON.parse(text) as GameSearch;
    found.hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.path.localeCompare(b.path));
    assert.equal(JSON.stringify(found), JSON.stringify(await searchGameProject(root, q, { ...(kind ? { kind } : {}), limit })), url);
  }
});

test("the checkpoints' size: kesherd counts what the app counts", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const store = join(dir, "checkpoints");
  const s = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, config: { ...kesherd(on).config, checkpoints: { retentionDays: 14, maxGb: 2 } }, conversations: { checkpoints: new Checkpoints(store, { retentionDays: () => 14, maxBytes: () => 2 } as never) } }) as never;
  const here = app();
  const there = app();
  await checkpointRoutes(here, s(false));
  await checkpointRoutes(there, s(true));
  await same(here, there, "/api/checkpoints");
  await files(store, { "shared/a.git/objects/x": "12345", "shared/a.git/HEAD": "ref", "old.git/y": "1", "שלום/קובץ": "אבג" });
  await same(here, there, "/api/checkpoints");
  assert.ok(await askKesherdFor("/api/checkpoints", s(true), undefined, { method: "POST", body: { dir: store } }));
});

test("the chat reports' lists: kesherd's rows give the app's lists", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const numbers = (messages: number, extra = {}) => ({ messages, people: [{ name: "א" }, { name: "b" }], ...extra });
  const report = (id: string, at: string, more: object) => JSON.stringify({ id, title: `דוח ${id}`, kind: "friends", status: "done", createdAt: at, source: "whatsapp", numbers: numbers(5), followUps: [], ...more });
  await files(join(dir, "chat-reports"), {
    "report-00001/report.json": report("report-00001", "2026-01-02T00:00:00.000Z", { numbers: numbers(7, { from: "2025-01-01", to: "2025-02-01" }) }),
    "report-00002/report.json": report("report-00002", "2026-01-03T00:00:00.000Z", { numbers: numbers(7, { from: "2025-01-01", to: "2025-02-01" }) }),
    "report-00003/report.json": report("report-00003", "2026-01-01T00:00:00.000Z", { hasChat: false }),
    "report-00004/report.json": report("report-00004", "2026-01-01T00:00:00.000Z", { numbers: numbers(0) }),
    "report-00005/other.txt": "x",
    "short/report.json": report("short", "2026-01-05T00:00:00.000Z", {}),
  });
  const s = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, config: { ...kesherd(on).config, activeModels: {}, parts: {} } }) as never;
  const here = app();
  const there = app();
  await chatReportRoutes(here, s(false));
  await chatReportRoutes(there, s(true));
  await same(here, there, "/api/chat-reports", "/api/chat-reports/chats");
  assert.ok(await askKesherdFor("/api/chat-reports", s(true)));
});

test("the journal's search of the days: kesherd finds what the app finds", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const root = join(dir, "journal");
  const id = "0f0f0f0f-0000-4000-8000-000000000001";
  const capture = (t: number, title: string, more = {}) => JSON.stringify({ t, app: "Code", title, ...more });
  // Recent days: the journal deletes old ones by itself.
  const day = (d: number) => new Date(Date.now() - (5 - d) * 86_400_000).toISOString().slice(0, 10);
  for (let d = 1; d <= 4; d++) {
    await files(join(root, day(d)), {
      "captures.jsonl": [capture(d * 1000 + 1, "Needle window", { frame: "120000.jpg" }), capture(d * 1000 + 2, "Needle window"), "not json", capture(d * 1000 + 3, "other", { text: `${"מילים ".repeat(30)}the NEEDLE  \n here` }), capture(d * 1000 + 4, "", { skipped: "private" }), capture(d * 1000 + 5, "last", { text: "needle again", idle: true })].join("\n"),
      "insights.json": JSON.stringify({ observations: [{ t0: d * 1000 + 9, t1: 1, text: "Saw a needle", kind: "work" }, { t0: d * 1000, text: "hay" }], actions: [{ t: d * 1000 + 1, text: "find the Needle", state: "open" }], summarizedTo: 0 }),
      [`meetings/${id}.json`]: JSON.stringify({ id, t0: d * 1000 + 7, title: "Needle talk", summary: "nothing", segments: d % 2 ? [{ t: d * 1000 + 8, text: "a needle was said" }] : [] }),
      "meetings/notes.txt": "x",
    });
  }
  await files(root, { "entities.json": JSON.stringify([{ id: "e1", name: "Needle Inc", aliases: [], kind: "org", days: [day(2)], lastSeen: 2500, firstSeen: 1 }]) });
  const journal = new Journal(root, () => undefined);
  await journal.listEntities();
  const s = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, library: { listConversations: () => [] }, journal }) as never;
  const here = app();
  const there = app();
  await journalRoutes(here, s(false));
  await journalRoutes(there, s(true));
  await same(here, there, "/api/journal/search?q=needle", "/api/journal/search?q=NEEDLE%20talk", "/api/journal/search?q=%D7%9E%D7%99%D7%9C%D7%99%D7%9D%20needle", "/api/journal/search?q=nothing");
  const body = { words: ["needle"], have: 0, limit: 3 };
  assert.ok(await askKesherdFor("/api/journal/search/days", s(true), undefined, { method: "POST", body }), "kesherd searches the days");
});

test("the journal's day and week: kesherd's captures give the app's answer", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const root = join(dir, "journal");
  // Recent days: the journal deletes old ones by itself.
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const day = (back: number) => key(new Date(today.getTime() - back * 86_400_000));
  const capture = (t: number, title: string, more = {}) => JSON.stringify({ t, app: "Code", title, ...more });
  for (const back of [0, 1, 3, 9]) {
    const t0 = today.getTime() - back * 86_400_000;
    await files(join(root, day(back)), {
      "captures.jsonl": [
        capture(t0, "Zoom meeting", { text: `${"מילים ".repeat(100)}end`, frame: "120000.jpg" }),
        capture(t0 + 30_000, "emoji at the cut", { text: `${"x".repeat(399)}😀 after` }),
        "not json",
        capture(t0 + 60_000, "half a pair far on", { text: `${"y".repeat(500)}\ud800` }),
        capture(t0 + 90_000, "", { idle: true, text: "" }),
        capture(t0 + 120_000, "private", { skipped: "private" }),
        "",
      ].join("\n"),
    });
  }
  const journal = new Journal(root, () => undefined);
  await journal.listEntities();
  const s = (on: boolean) => ({ ...kesherd(on), paths: { root: dir }, library: { listConversations: () => [] }, journal }) as never;
  const here = app();
  const there = app();
  await journalRoutes(here, s(false));
  await journalRoutes(there, s(true));
  await same(here, there, `/api/journal/day/${day(0)}`, `/api/journal/day/${day(2)}`, "/api/journal/day/nonsense", `/api/journal/week/${day(0)}`);
  const body = { days: [day(0), day(1)], text: 400 };
  assert.ok(await askKesherdFor("/api/journal/captures", s(true), undefined, { method: "POST", body }), "kesherd reads the captures");
});
