/** The identity check of the record lists kesherd reads for the app (game checkpoints, and the ones below). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { AssetStore } from "./assets.js";
import { bankRoutes } from "./routes/bank.js";
import { DesignProposals } from "./design-proposals.js";
import { designProposalRoutes } from "./routes/design-proposals.js";
import { GameCheckpoints } from "./game-checkpoints.js";
import { askKesherdFor } from "./kesherd-port.js";
import { gamesRoutes } from "./routes/games.js";
import { ideasRoutes } from "./routes/ideas.js";
import type { KesherServices } from "./services.js";
import { skillRoutes } from "./routes/skills.js";
import { SkillStore } from "./skill-store.js";
import { UnityCli } from "./unity-cli.js";
import { UnrealBridge } from "./unreal-bridge.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A data folder, a running kesherd, and apps over the same files. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-records "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, ["Game משחק É", "assets", "data", "designs", "gone", "heavy", "ideas", "plugin", "skills"].map((n) => join(dir, n)))) }, stdio: "ignore" });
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
    assert.equal(a.statusCode, 200, `${url}: ${a.body}`);
    assert.equal(b.statusCode, 200, `${url}: ${b.body}`);
    assert.equal(b.body, a.body, url);
  }
}

/** Writes made-up files, with their folders. */
async function files(root: string, list: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(list)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

test("a game project's checkpoints: kesherd's answer equals the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const project = join(dir, "Game משחק É");
  await files(project, { "Assets/Door.cs": "class Door {}\n", "ProjectSettings/x": "" });
  const folder = join(dir, "heavy", "game-checkpoints");
  const store = new GameCheckpoints(() => folder, () => ({ days: 30, maxMB: 4096 }));
  const services = (on: boolean) => {
    const config = { ...kesherd(on).config, unity: { projects: [project] }, gameCheckpoints: { days: 30, maxMB: 4096 } };
    const unity = new UnityCli(config.unity, async () => undefined, async () => ({ code: 1, stdout: "", stderr: "" }), join(dir, "data", "unity"));
    return { ...kesherd(on), config, unity, unreal: new UnrealBridge(join(dir, "data", "unreal")), paths: { root: dir }, gameCheckpoints: store, saveConfig: async () => undefined, godot: { status: () => ({ connected: false, latest: "" }) }, notifier: { send: async () => [] } } as unknown as KesherServices;
  };
  const here = app();
  const there = app();
  await gamesRoutes(here, services(false));
  await gamesRoutes(there, services(true));
  const one = `/api/games/checkpoints?engine=unity&project=${encodeURIComponent(project)}`;
  await same(here, there, "/api/games/checkpoints", one);
  await store.beforeSave("unity", project, "source", "Save Assets/Door.cs", [join(project, "Assets", "Door.cs")]);
  await store.beforeSave("unity", project, "chat", "Make Window.cs", [join(project, "Assets", "Door.cs"), join(project, "Assets", "Window.cs")]);
  await same(here, there, "/api/games/checkpoints", one);
  const ask = () => askKesherdFor("/api/games/checkpoints", services(true), { "x-kesher-folder": folder });
  assert.ok(await ask(), "kesherd reads the index");
  await writeFile(join(folder, "index.json"), '[{"id":1}]');
  assert.equal(await ask(), undefined, "an unusual index is left to the app");
});

test("the skills: kesherd's list equals the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const own = join(dir, "skills");
  const plugin = join(dir, "plugin");
  await files(own, {
    "b-two/SKILL.md": '---\r\nname: "b-two"\r\ndescription: \'Second: עברית\'\r\nlicense: MIT\r\n---\r\nbody',
    "Upper/SKILL.md": `---\ndescription: ${"d".repeat(1100)}\n---\n`,
    "no-description/SKILL.md": "---\nname: x\n---\n",
    "plain/SKILL.md": "no frontmatter",
    "empty/readme.md": "",
  });
  await files(plugin, { "a_one/SKILL.md": "---\nname: b-two\ndescription: shadowed\n---\n", "z/SKILL.md": "---\nname: a one\ndescription: z\n---\n" });
  const services = (on: boolean) => {
    const skills = new SkillStore(own);
    skills.setExtraRoots(() => [plugin, join(dir, "gone")]);
    return { ...kesherd(on), paths: { root: dir }, skills } as unknown as KesherServices;
  };
  const here = app();
  const there = app();
  await skillRoutes(here, services(false));
  await skillRoutes(there, services(true));
  await same(here, there, "/api/skills");
  assert.ok(await askKesherdFor("/api/skills", services(true), undefined, { method: "POST", body: { roots: [own, plugin] } }), "kesherd reads the folders");
});

test("the saved ideas: kesherd's sessions give the app's list", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const root = join(dir, "ideas");
  const session = (id: string, at: number, extra: object) => JSON.stringify({ id, t: at, status: "done", ...extra }, null, 1);
  const idea = (title: string, verdict?: string) => ({ id: title, title, prompt: "a long prompt", ...(verdict ? { verdict } : {}) });
  await files(root, {
    "one.json": session("one", 1, { transcript: "שלום\nworld", ideas: [idea("a", "good"), idea("ב"), idea("c"), idea("d", "good")] }),
    "two.json": session("two", 2, { ideas: [] }),
    "not a session.json": "{}",
  });
  const services = (on: boolean) => ({
    ...kesherd(on),
    config: { ...kesherd(on).config, ideas: { keepAudio: "off", keepAudioDays: 1, audioCapGb: 1 }, heavy: {}, speech: {} },
    paths: { root: dir },
  }) as unknown as KesherServices;
  const here = app();
  const there = app();
  await ideasRoutes(here, services(false));
  await ideasRoutes(there, services(true));
  // Niqqud, quote marks, capitals and a word of an idea are searched as the app searches them; the last two find nothing.
  const searches = ["world", "שָׁלוֹם World", "LONG prompt", '"wor', "ב", "absent", "world absent"];
  await same(here, there, "/api/ideas", ...searches.map((q) => `/api/ideas?q=${encodeURIComponent(q)}`));
  const ask = (q?: string) => askKesherdFor("/api/ideas", services(true), undefined, { method: "POST", body: { dir: root, ...(q ? { q } : {}) } });
  assert.ok(await ask(), "kesherd reads the sessions");
  const found = JSON.parse((await ask("שלום"))!) as { sessions: Array<{ id: string }>; searched: boolean };
  assert.deepEqual([found.sessions.map((s) => s.id), found.searched], [["one"], true], "kesherd searched");
  await writeFile(join(root, "broken.json"), "{");
  assert.equal(await ask(), undefined);
  await same(here, there, "/api/ideas");
});

test("the design proposals: a list over kesherd's texts equals the app's", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const root = join(dir, "designs");
  const design = (id: string, screen: string) => JSON.stringify({ id, title: `עיצוב ${screen}`, screen, state: "waiting", receivedAt: "2026-12-01T00:00:00.000Z", render: "done", notes: "n".repeat(700) }, null, 1);
  await files(root, {
    "d-20261201-aaaaaa/proposal.json": design("d-20261201-aaaaaa", "home"),
    "d-20261201-bbbbbb/proposal.json": design("d-20261201-bbbbbb", "chat"),
    "d-20261201-cccccc/proposal.json": "{",
    "d-20261201-dddddd/page.html": "",
  });
  const store = () => new DesignProposals({ dir: root } as never);
  const ask = (dirAsked: string) => askKesherdFor("/api/design-proposals", { ...kesherd(true), paths: { root: dir } } as never, undefined, { method: "POST", body: { dir: dirAsked } });
  const here = app();
  const there = app();
  await designProposalRoutes(here, store());
  let asked: string | undefined;
  await designProposalRoutes(there, store(), async (d) => (asked = await ask(d)));
  await same(here, there, "/api/design-proposals?fields=summary", "/api/design-proposals", "/api/design-proposals?fields=canvas");
  assert.deepEqual(Object.keys((JSON.parse(asked!) as { texts: object }).texts).length, 3);
});

test("the asset records: kesherd's records give the app's bank", { skip }, async (t) => {
  const { dir, app, kesherd } = await setup(t);
  const assets = join(dir, "assets");
  await mkdir(assets);
  const store = new AssetStore(assets);
  await store.save(Buffer.from("1"), "image/png", { sourceModelId: "m", meta: { prompt: "חתול".repeat(30), seed: 7 } });
  await store.save(Buffer.from("22"), "audio/mpeg", { meta: { use: "speech" } });
  await store.save(Buffer.from("333"), "model/gltf-binary");
  await store.save(Buffer.from("4"), "text/plain");
  const gone = await store.save(Buffer.from("5"), "video/mp4");
  await rm(store.fileOf(gone));
  const services = (on: boolean) => ({ ...kesherd(on), paths: { root: dir, assets }, assets: store, library: { listConversations: () => [] }, conversations: {} }) as unknown as KesherServices;
  const here = app();
  const there = app();
  await bankRoutes(here, services(false));
  await bankRoutes(there, services(true));
  await same(here, there, "/api/bank", "/api/bank?kind=audio");
  const ask = () => askKesherdFor("/api/bank/records", services(true), undefined, { method: "POST", body: { dir: assets } });
  assert.equal((JSON.parse((await ask())!) as { records: unknown[] }).records.length, 4);
  await writeFile(join(assets, "0f8fad5b-d9cb-469f-a165-70867728950e.json"), "{");
  assert.equal(await ask(), undefined);
  await same(here, there, "/api/bank");
});
