/** The identity check of more file-reading routes moved to kesherd (phone logs, and the rest below). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { Pipelines } from "./pipelines.js";
import { TaskBoard } from "./task-board.js";
import { godotSceneRoutes } from "./routes/godot-scene.js";
import { unitySceneRoutes } from "./routes/unity-scene.js";
import { unrealLevelRoutes } from "./routes/unreal-level.js";
import { unrealLogRoute } from "./routes/unreal-log.js";
import { unrealSourceRoutes } from "./routes/unreal-source.js";
import { phoneLogRoutes } from "./routes/phone-log.js";
import { Study } from "./study.js";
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

/** A data folder, a running kesherd and an app without kesherd to compare it with. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-reads "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, ["Levels משחק", "My Game משחק", "Shooter משחק", "outputs", "pipelines", "unity", "unity-empty", "unity-none"].map((n) => join(dir, n)))) }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    await stopChild(child);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  for (let i = 0; i < 100 && (await askKesherdRoute("/api/phone/logs", dir, options)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  const ask = (url: string) => askKesherdRoute(url, dir, options);
  /** kesherd's answers are the app's, byte for byte. */
  const same = async (...urls: string[]) => {
    for (const url of urls) {
      const here = await app.inject({ url });
      assert.equal(here.statusCode, 200, `${url}: ${here.body}`);
      assert.equal(await ask(url), here.body, url);
    }
  };
  /** Left to the app. */
  const left = async (...urls: string[]) => {
    for (const url of urls) assert.equal(await ask(url), undefined, url);
  };
  return { dir, app, ask, same, left, options };
}

test("phone logs: kesherd's answers equal the app's", { skip }, async (t) => {
  const { dir, app, same, left } = await setup(t);
  await phoneLogRoutes(app, { paths: { root: dir } } as never);
  await same("/api/phone/logs");
  const logs = join(dir, "phone-logs");
  await mkdir(logs);
  await writeFile(join(logs, "phone-2026-12-01T10-00-00-000.txt"), "app 1 · טלפון\nsecond\r\n");
  await writeFile(join(logs, "phone-2026-12-02T10-00-00-000.txt"), `${"x".repeat(300)}\n\u0001"`);
  await writeFile(join(logs, "notes.txt"), "x");
  await same("/api/phone/logs", "/api/phone/logs/phone-2026-12-01T10-00-00-000.txt?as=json", "/api/phone/logs/phone-2026-12-02T10-00-00-000.txt?as=json");
  await left("/api/phone/logs/phone-2026-12-01T10-00-00-000.txt", "/api/phone/logs/notes.txt?as=json", "/api/phone/logs/phone-9.txt?as=json");
});

test("pipelines: kesherd reads them as the app does", { skip }, async (t) => {
  const { dir, ask, left } = await setup(t);
  const pipelines = new Pipelines(join(dir, "pipelines"), join(dir, "outputs"), {} as never);
  const listed = async () => assert.equal(await ask("/api/pipelines"), JSON.stringify({ pipelines: await pipelines.list() }));
  await listed();
  const step = { id: "", type: "write_file", name: "out.txt", content: "שלום {{x}}" } as never;
  for (const name of ["beta", "Alpha 2", "alpha 10", "ךב", "כא", "שלום"]) await pipelines.save({ name, steps: [step], inputs: [] });
  await listed();
  for (const p of await pipelines.list()) assert.equal(await ask(`/api/pipelines/${p.id}`), JSON.stringify(await pipelines.get(p.id)));
  await pipelines.save({ name: "Image → video", steps: [step], inputs: [] });
  await left("/api/pipelines", "/api/pipelines/none", "/api/pipelines/a_b");
});

test("pipelines: kesherd deletes one as the app does", { skip }, async (t) => {
  const { dir, options } = await setup(t);
  const pipelines = new Pipelines(join(dir, "pipelines"), join(dir, "outputs"), {} as never);
  const { id } = await pipelines.save({ name: "gone", steps: [{ id: "", type: "write_file", name: "a.txt", content: "a" } as never], inputs: [] });
  const remove = (name: string) => askKesherdRoute(`/api/pipelines/${name}`, dir, options, undefined, { method: "DELETE", body: {} });
  assert.equal(await remove("a_b"), undefined);
  assert.equal(await remove(id), JSON.stringify({ ok: true }));
  assert.equal(await pipelines.get(id), undefined);
  assert.equal(await remove(id), JSON.stringify({ ok: true }), "already gone");
});

test("self-work board: kesherd reads it as the app does", { skip }, async (t) => {
  const { dir, ask, left } = await setup(t);
  const file = join(dir, "self-work", "board.json");
  const board = new TaskBoard(file);
  const same = async () => assert.equal(await ask("/api/self-work/board"), JSON.stringify(await board.read()));
  await same();
  await board.change("roee", [{ op: "add", title: "שלום \"1\"", details: "a\nb" }, { op: "add", title: "two", category: "fable" }]);
  await board.change("claude", [{ op: "claim", id: "t1" }, { op: "note", text: "n" }]);
  await same();
  await writeFile(file, JSON.stringify({ tasks: [{ id: "t1", title: "  [cool DOWN] old", status: "open" }, { id: "t2", title: "[Fable] x", size: "huge" }] }));
  await same();
  await writeFile(file, "{");
  await left("/api/self-work/board");
});

/** Writes made-up files under a folder. */
async function files(root: string, entries: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(entries)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
}

test("Godot and Unity scene lists: kesherd's answers equal the app's", { skip }, async (t) => {
  const { dir, app, same, left } = await setup(t);
  await godotSceneRoutes(app, {} as never);
  await unitySceneRoutes(app);
  const godot = join(dir, "My Game משחק");
  await files(godot, { "project.godot": "", "b.tscn": "", "A.TSCN": "", "levels/one.tscn": "", "levels/note.txt": "", ".godot/x.tscn": "", "addons/y.tscn": "" });
  const unity = join(dir, "unity");
  await files(unity, {
    "ProjectSettings/EditorBuildSettings.asset": "  - enabled: 1\r\n    path: Assets/Scenes/Main.unity\r\n    path: Library/Other.unity\r\n    path: Assets/gone.unity\r\n",
    "Assets/Scenes/Main.unity": "abc",
    "Assets/b.unity": "",
    "Assets/A.Unity": "1",
    "Assets/skip~/c.unity": "1",
    "Packages/com.x/Demo.unity": "12",
  });
  const bare = join(dir, "unity-empty");
  await files(bare, { "ProjectSettings/x.txt": "" });
  await mkdir(join(bare, "Assets"));
  const none = join(dir, "unity-none");
  await files(none, { "ProjectSettings/x.txt": "", "Assets/readme.txt": "" });
  const q = encodeURIComponent;
  await same(`/api/godot/scenes?project=${q(godot)}`, ...[unity, bare, none].map((p) => `/api/unity/scenes?project=${q(p)}`));
  await left(`/api/godot/scenes?project=${q(dir)}`, "/api/godot/scenes", `/api/unity/scenes?project=${q(godot)}`, `/api/unity/scenes?project=${q(`${unity}/Assets/..`)}`);
});

test("Unreal log and source: kesherd's answers equal the app's", { skip }, async (t) => {
  const { dir, app, ask, same, left } = await setup(t);
  const project = join(dir, "Shooter משחק");
  await files(project, {
    "Shooter.uproject": "{}",
    "Saved/Logs/Shooter.log": "\uFEFFone KesherAI\r\ntwo\nthree kesherai\r\n",
    "Saved/Logs/other.log": "x",
    "Source/Game/A.cpp": "// שלום\r\nint x;\n",
    "Source/Game/Game.Build.cs": "",
    "Source/Game/note.txt": "",
    "Source/Intermediate/skip.h": "",
    "Config/DefaultGame.ini": "[x]",
  });
  unrealLogRoute(app, async () => [{ kind: "unreal", name: "Shooter", path: project } as never]);
  unrealSourceRoutes(app, { unreal: { projectFile: join(project, "Shooter.uproject"), connected: false }, paths: { root: dir }, config: {} } as never);
  const q = encodeURIComponent;
  const log = `/api/unreal/log?project=${q(project)}`;
  // The app sends the found project's name with the request.
  for (const extra of ["", "&lines=2&grep=KESHERAI", "&lines=0"]) {
    const here = await app.inject({ url: `${log}${extra}` });
    assert.equal(here.statusCode, 200, here.body);
    assert.equal(await ask(`${log}${extra}&name=Shooter`), here.body, extra);
  }
  const source = `/api/unreal/source`;
  await same(`${source}/files?project=${q(project)}`, `${source}/file?project=${q(project)}&path=${q("Source/Game/A.cpp")}`, `${source}/file?project=${q(project)}&path=${q("Config/DefaultGame.ini")}`);
  await left(log, `${log}&lines=1.5&name=Shooter`, `${source}/files?project=${q(dir)}`, `${source}/file?project=${q(project)}&path=${q("Saved/Logs/other.log")}`, `${source}/file?project=${q(project)}&path=${q("Source/../Shooter.uproject")}`);
});

test("Unreal levels of a project without the plugin: kesherd's answer equals the app's", { skip }, async (t) => {
  const { dir, app, ask, left } = await setup(t);
  const project = join(dir, "Levels משחק");
  const names = ["Level_10", "Level-2", "level 1", "Level.3", "LevelA", "levela2", "Maps/Zoo", "Maps_old/a", "maps2/B", "Developers/me/No", "__ExternalActors__/No", "bad(1)", "שלום"];
  await files(project, {
    "Levels.uproject": "{}",
    ...Object.fromEntries(names.map((n) => [`Content/${n}.umap`, n])),
    "Content/Level_10_BuiltData.uasset": "built",
    "Content/UI/w.uasset": "",
    "Content/.hidden/x.umap": "x",
  });
  await unrealLevelRoutes(app, { projectFile: join(project, "Levels.uproject") } as never);
  const url = `/api/unreal/levels?project=${encodeURIComponent(project)}`;
  const same = async () => {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, here.body);
    assert.equal(await ask(url), here.body);
  };
  await same();
  await rm(join(project, "Content"), { recursive: true });
  await same();
  await files(project, { "Plugins/KesherAIBridge/KesherAIBridge.uplugin": "{}" });
  await left(url, `/api/unreal/levels?project=${encodeURIComponent(dir)}`, "/api/unreal/levels");
});

test("study goal and recording settings: kesherd's answers equal the app's", { skip }, async (t) => {
  const { dir, app, same, left } = await setup(t);
  const store = new Study(join(dir, "study"), {} as never);
  app.get("/api/study/goal", async () => {
    const { lastReminded: _l, ...g } = await store.goal();
    return g;
  });
  app.get("/api/study/recordings", async () => store.recordingSettings());
  const urls = ["/api/study/goal", "/api/study/recordings"];
  await same(...urls);
  await files(join(dir, "study"), {
    "_goal.json": JSON.stringify({ on: true, targets: { minutes: 45, quizzes: 2 }, remind: "8:30", phone: true, lastReminded: "2026-12-01" }),
    "_recordings.json": JSON.stringify({ keep: false, deleteAfter: "30", asked: true }),
  });
  await same(...urls);
  await files(join(dir, "study"), { "_goal.json": JSON.stringify({ on: true, targets: { minutes: 9999 } }), "_recordings.json": "{}" });
  await left(...urls);
});
