/**
 * K70's boundary (Rust stage 6, part 6G): what stays in the app (the editor link and the scene and source writes) is
 * never asked of kesherd, and kesherd reads what the app wrote as the app does. The moved reads themselves are compared
 * in kesherd-port-reads.test.ts and kesherd-port-bytes.test.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import { askKesherdRoute, type KesherdPortOptions, type KesherdRequest } from "./kesherd-port.js";
import { godotSceneRoutes } from "./routes/godot-scene.js";
import { unrealLevelRoutes } from "./routes/unreal-level.js";
import { unrealSourceRoutes } from "./routes/unreal-source.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

const SCENE = ['[gd_scene format=3]', '[node name="Main" type="Node3D"]', '[node name="Crate" type="Node3D" parent="."]', "transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0)", ""].join("\n");
const MOVE = { path: "Crate", from: [1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0], transform: { basis: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [2.5, 0, -3] } };

/** A made-up Godot project and Unreal project side by side. */
async function projects(dir: string): Promise<{ godot: string; unreal: string }> {
  const godot = join(dir, "Godot משחק");
  const unreal = join(dir, "Unreal משחק");
  await mkdir(godot, { recursive: true });
  await mkdir(join(unreal, "Source", "Game"), { recursive: true });
  await writeFile(join(godot, "project.godot"), "");
  await writeFile(join(godot, "main.tscn"), SCENE);
  await writeFile(join(unreal, "Unreal.uproject"), "{}");
  await writeFile(join(unreal, "Source", "Game", "A.cpp"), "int x;\n");
  return { godot, unreal };
}

/** A request the app answers with a 200. */
async function ok(app: FastifyInstance, request: InjectOptions): Promise<string> {
  const reply = await app.inject(request);
  assert.equal(reply.statusCode, 200, `${String(request.url)}: ${reply.body}`);
  return reply.body;
}

test("K70: the editor link and the scene write never ask kesherd", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-k70 "));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { godot } = await projects(dir);
  const asked: string[] = [];
  const read = async (url: string) => void asked.push(url);
  const send = async (url: string) => (asked.push(url), false);
  await godotSceneRoutes(app, { status: () => ({ connected: false }) } as never, undefined, read, send);
  await unrealLevelRoutes(app, { standIn: async () => ({ actors: [] }), moveActors: async () => ({ written: 1 }) } as never, read);
  const from = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
  await ok(app, { url: "/api/unreal/level?path=%2FGame%2FMain" });
  await ok(app, { url: "/api/unreal/level/mesh?path=%2FGame%2FCube" });
  await ok(app, { method: "POST", url: "/api/unreal/level", payload: { path: "/Game/Main", moves: [{ id: "a", from, to: { ...from, scale: [1, 1, 1] } }] } });
  await ok(app, { method: "POST", url: "/api/godot/scene", payload: { project: godot, scene: "main.tscn", changes: [MOVE] } });
  assert.deepEqual(asked, []);
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A running kesherd over the made-up projects, and an app without kesherd. */
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-k70 "));
  const made = await projects(dir);
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [made.godot, made.unreal])) }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    await stopChild(child);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (url: string, sent?: KesherdRequest) => askKesherdRoute(url, dir, options, {}, sent);
  const up = `/api/godot/scenes?project=${encodeURIComponent(made.godot)}`;
  for (let i = 0; i < 100 && (await ask(up)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(await ask(up), "kesherd started");
  return { dir, app, ask, ...made };
}

test("K70: a running kesherd has no answer for what stays in the app", { skip }, async (t) => {
  const { ask, godot, unreal } = await setup(t);
  for (const url of ["/api/godot", "/api/godot/tree", "/api/godot/log", "/api/godot/screenshot", "/api/unreal/level?path=%2FGame%2FMain", "/api/unreal/level/mesh?path=%2FGame%2FCube"]) assert.equal(await ask(url), undefined, url);
  const writes: Array<[string, KesherdRequest]> = [
    ["/api/godot/scene", { method: "POST", body: { project: godot, scene: "main.tscn", changes: [MOVE] } }],
    ["/api/godot/play", { method: "POST", body: { action: "run" } }],
    ["/api/unreal/level", { method: "POST", body: { path: "/Game/Main", moves: [], project: unreal } }],
    ["/api/unreal/source/file", { method: "PUT", body: { project: unreal, path: "Source/Game/A.cpp", text: "int y;\n" } }],
    ["/api/unreal/source/compile", { method: "POST", body: { project: unreal } }],
  ];
  for (const [url, sent] of writes) assert.equal(await ask(url, sent), undefined, `${sent.method} ${url}`);
  assert.equal(await readFile(join(godot, "main.tscn"), "utf8"), SCENE);
  assert.equal(await readFile(join(unreal, "Source", "Game", "A.cpp"), "utf8"), "int x;\n");
});

test("K70: kesherd reads what the app wrote as the app does", { skip }, async (t) => {
  const { dir, app, ask, godot, unreal } = await setup(t);
  await godotSceneRoutes(app, { status: () => ({ connected: false }) } as never);
  unrealSourceRoutes(app, { unreal: { projectFile: join(unreal, "Unreal.uproject"), connected: false }, paths: { root: dir }, config: {} } as never);
  const same = async (url: string) => assert.equal(await ask(url), await ok(app, { url }), url);
  const q = encodeURIComponent;

  await ok(app, { method: "POST", url: "/api/godot/scene", payload: { project: godot, scene: "main.tscn", changes: [MOVE] } });
  assert.notEqual(await readFile(join(godot, "main.tscn"), "utf8"), SCENE);
  await same(`/api/godot/scene?project=${q(godot)}&scene=main.tscn`);
  // The copy kept beside the scene (.tscn.kesher-bak) is not listed as a scene by either.
  await same(`/api/godot/scenes?project=${q(godot)}`);

  await ok(app, { method: "PUT", url: "/api/unreal/source/file", payload: { project: unreal, path: "Source/Game/B.h", text: "// שלום\r\nint y;\n" } });
  await same(`/api/unreal/source/files?project=${q(unreal)}`);
  await same(`/api/unreal/source/file?project=${q(unreal)}&path=${q("Source/Game/B.h")}`);
});
