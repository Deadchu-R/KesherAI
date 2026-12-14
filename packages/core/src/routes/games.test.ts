import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gamesRoutes, renderBackAfterBatch, syncNote } from "./games.js";
import { UnityCli, type CliRunner } from "../unity-cli.js";
import { UnrealBridge } from "../unreal-bridge.js";
import type { KesherServices } from "../services.js";
import type { Note } from "../notify.js";
import type { UnityProcesses } from "../unity-running.js";
import { GameCheckpoints } from "../game-checkpoints.js";
import { encodePng } from "../flat-image.js";
import { imageSize } from "../image-ops.js";

test("a sync note only for a failure or a clash", () => {
  assert.equal(syncNote({ engine: "unity", project: "/p/Game", applied: 3, failed: 0, clashes: 0 }), undefined);
  assert.match(syncNote({ engine: "unity", project: "/p/Game", applied: 0, failed: 0, clashes: 2 })!.title, /Sync clash: Game/);
  assert.match(syncNote({ engine: "unreal", project: "Shooter", applied: 0, failed: 1, clashes: 0, error: "boom" })!.title, /Sync failed: Shooter/);
});

test("Game projects: a Unity project with a clash, both sides on the sheet, and the choice applied", async () => {
  const home = await mkdtemp(join(tmpdir(), "kesher-games-"));
  const project = join(home, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "ProjectSettings"));
  await writeFile(join(project, "Assets", "Door.asset"), "x");
  await mkdir(join(project, "KesherAI"));
  await writeFile(join(project, "KesherAI", "pending-moves.json"), JSON.stringify({ "Assets/Main.unity": [{}, {}] }));
  const run: CliRunner = async (args) => (args[0] === "--version" ? { code: 0, stdout: "1", stderr: "" } : { code: 12, stdout: "{}", stderr: "" });
  const config = { unity: { projects: [project], active: project } };
  const unity = new UnityCli(config.unity, async () => undefined, run, join(home, "data", "unity"));
  const unreal = new UnrealBridge(join(home, "data", "unreal"));
  const sent: Note[] = [];
  const s = { unity, unreal, config, paths: { root: join(home, "data") }, godot: { status: () => ({ connected: false, latest: "" }) }, notifier: { send: async (n: Note) => { sent.push(n); return []; } } } as unknown as KesherServices;
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = Fastify();
  try {
    // A lock file left by a crash (no Unity runs) is not an open editor; with a Unity running on it, it is.
    await mkdir(join(project, "Temp"));
    await writeFile(join(project, "Temp", "UnityLockfile"), "");
    let procs: UnityProcesses = { projects: [], unnamed: false };
    await gamesRoutes(app, s, async () => procs);
    const openNow = async () => ((await app.inject({ url: "/api/games" })).json() as { projects: Array<{ engine: string; open: boolean }> }).projects.find((x) => x.engine === "unity")!.open;
    assert.equal(await openNow(), false, "stale lock file");
    procs = { projects: [project], unnamed: false };
    assert.equal(await openNow(), true);
    const q = await unity.enqueue({ project, path: "Assets/Door.asset", graph: "", ops: [{ op: "add", type: "branch" }], baseAt: new Date(Date.now() - 60_000).toISOString(), baseSig: { u1: "Start" } });
    const t = Date.now() / 1000;
    await utimes(join(project, "Assets", "Door.asset"), t, t);
    await unity.syncNow(project);
    assert.equal(sent.length, 1, "notified once for the clash");
    assert.equal(sent[0]!.path, "#/games?sync=1");
    const home1 = (await app.inject({ url: "/api/games" })).json() as { projects: Array<{ engine: string; pending: number; moves: number; clashes: number; canSync: boolean }>; clashes: number };
    const p = home1.projects.find((x) => x.engine === "unity")!;
    assert.deepEqual([p.pending, p.moves, p.clashes, p.canSync, home1.clashes], [3, 2, 1, true, 1]);
    const c = (await app.inject({ url: "/api/games/conflicts" })).json().conflicts as Array<{ id: string; name: string; mine: string[] }>;
    assert.deepEqual([c[0]!.id, c[0]!.name, c[0]!.mine], [q.id, "Door", ["+ branch"]]);
    assert.equal((await app.inject({ method: "POST", url: `/api/games/conflicts/${q.id}`, payload: { choice: "bad" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: `/api/games/conflicts/${q.id}`, payload: { choice: "engine" } })).json().ok, true);
    assert.equal((await unity.queue()).length, 0);
    assert.equal((await app.inject({ method: "POST", url: `/api/games/conflicts/${q.id}`, payload: { choice: "engine" } })).statusCode, 404);
    // Search with Unity closed: the project's assets, and only projects found on this computer.
    const found = (await app.inject({ url: `/api/games/search?engine=unity&project=${encodeURIComponent(project)}&q=door` })).json() as { results: Array<{ hits: Array<{ kind: string; path: string }> }> };
    assert.deepEqual(found.results[0]!.hits.map((h) => [h.kind, h.path]), [["asset", "Assets/Door.asset"]]);
    assert.equal((await app.inject({ url: "/api/games/search?engine=unity&project=%2Fetc&q=passwd" })).statusCode, 400);
    // Only projects found on this computer can be synced.
    assert.equal((await app.inject({ method: "POST", url: "/api/games/sync", payload: { engine: "unity", project: "/etc" } })).statusCode, 400);
  } finally {
    process.env.HOME = oldHome;
    await app.close();
  }
});

test("Game projects: checkpoints listed, compared, restored, and the limits saved", async () => {
  const home = await mkdtemp(join(tmpdir(), "kesher-games-cp-"));
  const project = join(home, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "ProjectSettings"));
  await writeFile(join(project, "Assets", "Door.cs"), "class Door {}\n");
  const config = { unity: { projects: [project] }, gameCheckpoints: { days: 30, maxMB: 4096 } };
  const store = new GameCheckpoints(() => join(home, "heavy", "game-checkpoints"), () => config.gameCheckpoints);
  const unreal = new UnrealBridge(join(home, "data", "unreal"));
  const unity = new UnityCli(config.unity, async () => undefined, async () => ({ code: 1, stdout: "", stderr: "" }), join(home, "data", "unity"));
  const s = { unity, unreal, config, paths: { root: join(home, "data") }, gameCheckpoints: store, saveConfig: async () => undefined, godot: { status: () => ({ connected: false, latest: "" }) }, notifier: { send: async () => [] } } as unknown as KesherServices;
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = Fastify();
  try {
    await gamesRoutes(app, s);
    const cp = await store.beforeSave("unity", project, "source", "Save Assets/Door.cs", [join(project, "Assets", "Door.cs")]);
    await writeFile(join(project, "Assets", "Door.cs"), "class Door { void Open() {} }\n");
    const list = (await app.inject({ url: `/api/games/checkpoints?engine=unity&project=${encodeURIComponent(project)}` })).json() as { checkpoints: Array<{ id: string; files: Array<{ rel: string }> }>; bytes: number };
    assert.deepEqual([list.checkpoints[0]!.id, list.checkpoints[0]!.files[0]!.rel], [cp!.id, "Assets/Door.cs"]);
    assert.ok(list.bytes > 0);
    const d = (await app.inject({ url: `/api/games/checkpoints/${cp!.id}/diff?path=Assets/Door.cs` })).json() as { binary: boolean; diff: string };
    assert.equal(d.binary, false);
    assert.match(d.diff, /\+class Door \{ void Open/);
    assert.equal((await app.inject({ method: "POST", url: `/api/games/checkpoints/${cp!.id}/restore` })).json().restored, 1);
    assert.equal(await readFile(join(project, "Assets", "Door.cs"), "utf8"), "class Door {}\n");
    assert.equal((await app.inject({ method: "PUT", url: "/api/games/checkpoints/settings", payload: { days: 0, maxMB: 10 } })).statusCode, 400);
    assert.deepEqual((await app.inject({ method: "PUT", url: "/api/games/checkpoints/settings", payload: { days: 7, maxMB: 500 } })).json().limits, { days: 7, maxMB: 500 });
    assert.equal((await app.inject({ url: "/api/games/checkpoints?engine=unity&project=%2Fetc" })).statusCode, 400);
  } finally {
    process.env.HOME = oldHome;
    await app.close();
  }
});

test("Draw a change: the engine's view when it gives one; the whole screen only from this computer", async () => {
  const home = await mkdtemp(join(tmpdir(), "kesher-games-shot-"));
  const project = join(home, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "ProjectSettings"));
  const config = { unity: { projects: [project] } };
  // The Unity CLI fails (no Editor open): no picture from the engine.
  const unity = new UnityCli(config.unity, async () => undefined, async () => ({ code: 1, stdout: "", stderr: "no editor" }), join(home, "data", "unity"));
  const unreal = new UnrealBridge(join(home, "data", "unreal"));
  const screen = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const s = { unity, unreal, config, paths: { root: join(home, "data") }, screen: { shot: async () => ({ png: screen, jpeg: screen, tiny: screen }) }, godot: { status: () => ({ connected: false, latest: "" }) }, notifier: { send: async () => [] } } as unknown as KesherServices;
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = Fastify();
  try {
    await gamesRoutes(app, s);
    const body = { engine: "unity", project };
    const here = await app.inject({ method: "POST", url: "/api/games/screenshot", payload: body, headers: { host: "127.0.0.1:3000" } });
    assert.equal(here.statusCode, 200);
    assert.equal(here.headers["x-shot-source"], "screen");
    assert.deepEqual(here.rawPayload, screen);
    // The phone (through the tunnel or the hub): never the whole screen from here.
    const phone = await app.inject({ method: "POST", url: "/api/games/screenshot", payload: body, headers: { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.5" } });
    assert.equal(phone.statusCode, 409);
    assert.equal(phone.json().code, "no-shot");
    // Only projects found on this computer.
    assert.equal((await app.inject({ method: "POST", url: "/api/games/screenshot", payload: { engine: "unity", project: "/etc" } })).statusCode, 400);
  } finally {
    process.env.HOME = oldHome;
    await app.close();
  }
});

test("Live scene view: the phone gets a smaller JPEG frame, this computer the full-size PNG (S5)", async () => {
  const home = await mkdtemp(join(tmpdir(), "kesher-games-frame-"));
  const project = join(home, "Level");
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "project.godot"), "config_version=5\n");
  const width = 1920;
  const height = 1080;
  // A busy picture (like a real scene), so the size check means something.
  const pixels = new Uint8Array(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 2654435761) >>> 24));
  const png = encodePng({ width, height, data: pixels });
  const godot = { status: () => ({ connected: true, latest: "", editor: { projectFile: join(project, "project.godot") } }), request: async () => ({ png: png.toString("base64") }) };
  const config = { unity: { projects: [] } };
  const unity = new UnityCli(config.unity, async () => undefined, async () => ({ code: 1, stdout: "", stderr: "" }), join(home, "data", "unity"));
  const s = { unity, unreal: new UnrealBridge(join(home, "data", "unreal")), config, paths: { root: join(home, "data") }, godot, notifier: { send: async () => [] } } as unknown as KesherServices;
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const app = Fastify();
  try {
    await gamesRoutes(app, s);
    const payload = { engine: "godot", project, view: "scene", engineOnly: true };
    const local = { host: "127.0.0.1:3000" };
    const here = await app.inject({ method: "POST", url: "/api/games/screenshot", payload, headers: local });
    assert.equal(here.headers["content-type"], "image/png");
    assert.equal(here.rawPayload.length, png.length);
    // Through the hub / a tunnel with no width: 960 px, JPEG, far lighter.
    const phone = await app.inject({ method: "POST", url: "/api/games/screenshot", payload, headers: { ...local, "x-forwarded-for": "203.0.113.5" } });
    assert.equal(phone.statusCode, 200);
    assert.equal(phone.headers["content-type"], "image/jpeg");
    assert.deepEqual(imageSize(phone.rawPayload), { width: 960, height: 540 });
    assert.ok(phone.rawPayload.length < png.length / 4);
    // The client's own width wins (also from this computer).
    const asked = await app.inject({ method: "POST", url: "/api/games/screenshot?w=480", payload, headers: local });
    assert.deepEqual(imageSize(asked.rawPayload), { width: 480, height: 270 });
    const webp = await app.inject({ method: "POST", url: "/api/games/screenshot?w=480&format=webp", payload, headers: local });
    assert.equal(webp.headers["content-type"], "image/webp");
  } finally {
    process.env.HOME = oldHome;
    await app.close();
  }
});

test("GE-13: renderBackAfterBatch captures a WebP and sends a phone card after a successful sync", async () => {
  const home = await mkdtemp(join(tmpdir(), "kesher-games-rb-"));
  const project = join(home, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "ProjectSettings"));
  const png = encodePng(new Uint8Array(4 * 100 * 100).fill(255), 100, 100);
  const sent: Note[] = [];
  const s = {
    config: { unity: { projects: [project], active: project } },
    paths: { root: join(home, "data") },
    godot: { status: () => ({ connected: false, latest: "" }) },
    unity: { hasProject: (p: string) => p === project },
    notifier: { send: async (n: Note) => { sent.push(n); return []; } },
  } as unknown as KesherServices;
  // Stub unityCapture to return our fake PNG without invoking the real CLI.
  const original = await import("../unity-tools.js");
  const stub = async () => png;
  Object.assign(original, { unityCapture: stub });
  try {
    await renderBackAfterBatch(s, { engine: "unity", project, applied: 2, failed: 0, clashes: 0 });
    assert.equal(sent.length, 1, "one notification sent");
    assert.match(sent[0]!.title, /Viewport updated/);
    assert.equal(sent[0]!.phone, true);
    assert.equal(sent[0]!.tags?.[0], "camera");
    const shot = await readFile(join(home, "data", "game-shots", "unity-Game-last.webp"));
    assert.ok(shot.length > 0, "WebP saved");
  } finally {
    Object.assign(original, { unityCapture: undefined });
  }
});