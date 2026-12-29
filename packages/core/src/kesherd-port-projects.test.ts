/** The identity check of the game project reads moved to kesherd: a Unity project's C# scripts and the projects found. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { findGameProjects, listUnityScripts } from "./game-projects.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { unrealRoutes } from "./routes/unreal.js";
import type { KesherServices } from "./services.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("Unity scripts: kesherd's answer equals the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-projects "));
  const app = await mkdtemp(join(tmpdir(), "kesherd-projects-app "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, [dir])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    for (const d of [dir, app]) await rm(d, { recursive: true, force: true });
  });
  const project = join(dir, "My Game פרויקט");
  for (const file of ["Assets/Scripts/Player.cs", "Assets/_Project/b.cs", "Assets/_code/c.cs", "Assets/Art/Deep/d.cs", "Assets/.hidden/no.cs", "Assets/StreamingAssets/no.cs", "Assets/notes.txt", "Assets/שלום.cs"]) {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await writeFile(join(project, file), "class A {}");
  }

  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (folder: string) => askKesherdRoute("/api/unity/scripts", app, options, { "x-kesher-folder": folder });
  for (let i = 0; i < 100 && (await ask(project)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  for (const folder of [project, dir]) assert.equal(await ask(folder), JSON.stringify(await listUnityScripts(folder)), folder);
  // Left to the app: no such folder, and a folder that is not a full path.
  for (const folder of [join(dir, "none"), "relative"]) assert.equal(await ask(folder), undefined, folder);
});

test("projects found: kesherd's answer equals the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "kesherd-found "));
  const port = await freePort();
  // A made-up computer: kesherd reads the home folder it is started with, and the app's side reads APPDATA too.
  const data = join(home, "KesherAI");
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), ...(await kesherdData(data, [join(home, "Elsewhere")])) }, stdio: "ignore" });
  const appData = process.env.APPDATA;
  process.env.APPDATA = join(home, "AppData", "Roaming");
  t.after(async () => {
    await stopChild(child);
    if (appData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = appData;
    await rm(home, { recursive: true, force: true });
  });
  const put = async (file: string, text = "") => {
    await mkdir(dirname(join(home, file)), { recursive: true });
    await writeFile(join(home, file), text);
  };
  for (const unity of ["Projects/Shooter", "Desktop/Games/Runner", "Elsewhere/Listed", "Elsewhere/Added"]) {
    await mkdir(join(home, unity, "Assets"), { recursive: true });
    await put(`${unity}/ProjectSettings/ProjectVersion.txt`, "m_EditorVersion: 6000.0.1f1\n");
  }
  await put("dev/Platformer/project.godot", 'config/features=PackedStringArray("4.6")\n');
  await put("Documents/Unreal Projects/Arena/Arena.uproject", '{"EngineAssociation":"5.6"}');
  await put("Documents/Unreal Projects/Clone/Inner/Inner.uproject", "{}");
  const hub = "AppData/Roaming/UnityHub/projects-v1.json";
  const list = (path: string) => JSON.stringify({ data: { a: { path, title: "Listed game" }, b: { path: join(home, "gone") } } });
  await put(hub, list(join(home, "Elsewhere", "Listed")));

  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const known = { unity: [join(home, "Elsewhere", "Added")] };
  const ask = (sent: object) => askKesherdRoute("/api/games/found", data, options, { "x-kesher-projects": JSON.stringify({ home, appData: process.env.APPDATA, ...sent }) });
  for (let i = 0; i < 100 && (await ask(known)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  const here = await findGameProjects({ ...known, home });
  assert.equal(here.length, 7);
  assert.equal(await ask(known), JSON.stringify({ projects: here }));
  // Left to the app: a path that is not a full one, sent or listed by the Hub.
  assert.equal(await ask({ unity: ["relative"] }), undefined);
  await put(hub, list("relative"));
  assert.equal(await ask(known), undefined);
});

test("Unreal projects: the route answers the same with kesherd on and off", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "kesherd-unreal "));
  const port = await freePort();
  const data = join(home, "KesherAI");
  const appData = join(home, "AppData", "Roaming");
  const roots = [join(home, "Documents")];
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, HOME: home, USERPROFILE: home, APPDATA: appData, ...(await kesherdData(data, roots)) }, stdio: "ignore" });
  // The route walks this process's home folder, so the made-up one stands in for it here too.
  const before = ["HOME", "USERPROFILE", "APPDATA", "KESHERD_TOKEN"].map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: appData, KESHERD_TOKEN: TOKEN });
  t.after(async () => {
    await stopChild(child);
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(home, { recursive: true, force: true });
  });

  const under = join(home, "Documents", "Unreal Projects");
  const plugins: Array<[string, string, string | undefined]> = [
    ["None", "5.4", undefined],
    ["Marked", "5.8", "\uFEFF" + JSON.stringify({ VersionName: "0.1.33" })],
    ["Unnamed", "4.27", "{}"],
    ["Broken", "5.0", "{"],
    ["Empty", "{0A1B-2C}", ""],
  ];
  for (const [name, engine, plugin] of plugins) {
    await mkdir(join(under, name), { recursive: true });
    await writeFile(join(under, name, `${name}.uproject`), JSON.stringify({ EngineAssociation: engine }));
    if (plugin === undefined) continue;
    await mkdir(join(under, name, "Plugins", "KesherAIBridge"), { recursive: true });
    await writeFile(join(under, name, "Plugins", "KesherAIBridge", "KesherAIBridge.uplugin"), plugin);
  }

  const url = `http://127.0.0.1:${port}`;
  const route = async (enabled: boolean) => {
    const app = Fastify();
    const unreal = { projectFile: join(under, "Marked", "Marked.uproject") };
    await unrealRoutes(app, { unreal, config: { kesherd: { enabled, url } }, paths: { root: data } } as unknown as KesherServices);
    const answer = await app.inject("/api/unreal/projects");
    await app.close();
    assert.equal(answer.statusCode, 200, answer.body);
    return answer.body;
  };
  const headers = { "x-kesher-projects": JSON.stringify({ unrealFile: join(under, "Marked", "Marked.uproject"), home, appData }), "x-kesher-bridge": "0.0.0" };
  const options: KesherdPortOptions = { enabled: true, target: { url, token: TOKEN } };
  const ask = () => askKesherdRoute("/api/unreal/projects", data, options, headers);
  for (let i = 0; i < 100 && (await ask()) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  // kesherd does answer, so the equality below compares its answer and not the app's twice.
  assert.ok(await ask());
  const own = await route(false);
  assert.equal((JSON.parse(own) as { projects: unknown[] }).projects.length, plugins.length);
  assert.equal(await route(true), own);
  // A name that is not text is left to the app, which still answers.
  await writeFile(join(under, "Unnamed", "Plugins", "KesherAIBridge", "KesherAIBridge.uplugin"), JSON.stringify({ VersionName: 5 }));
  assert.equal(await ask(), undefined);
  assert.equal(await route(true), await route(false));
});
