/** The identity check of the game checkpoints list moved to kesherd (`GET /api/games/checkpoints`, K146). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { GameCheckpoints } from "./game-checkpoints.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { UnityCli } from "./unity-cli.js";
import { UnrealBridge } from "./unreal-bridge.js";
import { gamesRoutes } from "./routes/games.js";
import type { KesherServices } from "./services.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("kesherd lists a game project's checkpoints as the app does", { skip }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "kesherd-games "));
  const project = join(home, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "ProjectSettings"));
  await writeFile(join(project, "Assets", "Door.cs"), "class Door {}\n");
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    child.kill();
    await app.close();
    await rm(home, { recursive: true, force: true });
  });
  const folder = join(home, "heavy", "game-checkpoints");
  const config = { unity: { projects: [project] }, gameCheckpoints: { days: 30, maxMB: 4096 } };
  const store = new GameCheckpoints(() => folder, () => config.gameCheckpoints);
  const unity = new UnityCli(config.unity, async () => undefined, async () => ({ code: 1, stdout: "", stderr: "" }), join(home, "data", "unity"));
  const s = { unity, unreal: new UnrealBridge(join(home, "data", "unreal")), config, paths: { root: join(home, "data") }, gameCheckpoints: store, saveConfig: async () => undefined, godot: { status: () => ({ connected: false, latest: "" }) }, notifier: { send: async () => [] } } as unknown as KesherServices;
  await gamesRoutes(app, s);
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (headers: Record<string, string>) => askKesherdRoute("/api/games/checkpoints", join(home, "data"), options, { "x-kesher-folder": folder, "x-kesher-limits": JSON.stringify(config.gameCheckpoints), ...headers });
  for (let i = 0; i < 100 && (await ask({})) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  // An empty store, then two checkpoints (one with a file added new), all projects and one.
  const same = async (url: string, headers: Record<string, string>) => {
    const here = await app.inject({ url });
    assert.equal(here.statusCode, 200, here.body);
    assert.equal(await ask(headers), here.body, url);
  };
  await same("/api/games/checkpoints", {});
  await store.beforeSave("unity", project, "source", "Save Assets/Door.cs", [join(project, "Assets", "Door.cs")]);
  await store.beforeSave("unity", project, "chat", "Make Window.cs", [join(project, "Assets", "Door.cs"), join(project, "Assets", "Window.cs")]);
  await same("/api/games/checkpoints", {});
  await same(`/api/games/checkpoints?engine=unity&project=${encodeURIComponent(project)}`, { "x-kesher-project": project });
  // Left to the app: no folder, no limits, a project of non-ASCII spelling.
  assert.equal(await askKesherdRoute("/api/games/checkpoints", join(home, "data"), options, { "x-kesher-limits": "{}" }), undefined);
  assert.equal(await askKesherdRoute("/api/games/checkpoints", join(home, "data"), options, { "x-kesher-folder": folder }), undefined);
  assert.equal(await ask({ "x-kesher-project": join(home, "Spiel é") }), undefined);
});
