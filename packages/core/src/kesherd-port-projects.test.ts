/** The identity check of the game project reads moved to kesherd: a Unity project's C# scripts and the projects found. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { findGameProjects, listUnityScripts } from "./game-projects.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdData } from "./test-utils.js";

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
    child.kill();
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
    child.kill();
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
