/** The identity check of engine discovery: made-up install trees, the app's lists against kesherd's. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GodotBridge } from "./godot-bridge.js";
import { runGodotScript, type GodotExec } from "./godot-fast.js";
import { godotExecInKesherd } from "./kesherd-engines.js";
import type { KesherdServices } from "./kesherd-port.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";
import { findUnityEditors } from "./unity-hub.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it, and off Linux, where the made-up
// home folder is not the only place looked in).
test("game engines: kesherd's lists equal the app's", { skip: !process.env.KESHERD_BIN || process.platform !== "linux" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "kesherd-engines home "));
  const app = await mkdtemp(join(tmpdir(), "kesherd-engines-app "));
  // The projects' folder is apart: kesherd never takes the home folder as an allowed one.
  const games = await mkdtemp(join(tmpdir(), "kesherd-engines games "));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  // Unity Hub's settings folder follows XDG_CONFIG_HOME when it is set (CI runners set it).
  const oldConfig = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, [games])) }, stdio: "ignore" });
  t.after(async () => {
    process.env.HOME = oldHome;
    if (oldConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldConfig;
    await stopChild(child);
    for (const d of [home, app, games]) await rm(d, { recursive: true, force: true });
  });
  for (const file of [
    join(app, "engines/godot/Godot_v4.3-stable_linux.x86_64"),
    join(home, "Downloads/Godot_v4.4.1-stable_mono/Godot_v4.4.1-stable_mono_win64.exe"),
    join(home, "Downloads/Godot_v4.4.1-stable_mono/readme.txt"),
    join(home, "Unity/Hub/Editor/6000.0.1f1/Editor/Unity"),
    join(home, "Unity/Hub/Editor/2022.3.10f1/Editor/Unity"),
    join(home, "Unity/Hub/Editor/6000.0.1f1/Editor/Data/Resources/PackageManager/ProjectTemplates/com.unity.template.urp-blank-17.0.3.tgz"),
    join(home, ".config/UnityHub/Templates/com.unity.template.3d.tgz"),
  ]) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "");
  }

  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = async (engine: string) => {
    for (let i = 0; ; i++) {
      const text = await askKesherdRoute(`/v1/game-engines?engine=${engine}`, app, options);
      if (text !== undefined) return JSON.parse(text) as Record<string, unknown[]>;
      assert.ok(i < 50, "kesherd does not answer");
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const godot = await new GodotBridge(join(app, "engines")).findGodot();
  assert.ok(godot.length >= 2);
  assert.deepEqual((await ask("godot")).godot, godot);
  const unity = findUnityEditors();
  assert.deepEqual(unity.map((e) => e.templates.length), [2, 1]);
  assert.equal(unity.length, 2);
  assert.deepEqual((await ask("unity")).unity, unity);

  // A headless run: kesherd runs the editor it found itself (here a script standing in for Godot), with the app's
  // arguments; outside the app's folders it declines and the app's runner is used.
  const editor = godot.find((g) => !g.csharp)!.path;
  await writeFile(editor, "#!/bin/sh\necho \"$@\"\necho 'SCRIPT ERROR: Parse Error: bad' >&2\n");
  await chmod(editor, 0o755);
  const services = { config: { kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } }, paths: { root: app } } as unknown as KesherdServices;
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => delete process.env.KESHERD_TOKEN);
  const local: GodotExec = async () => ({ code: 7, out: "local", timedOut: false });
  const run = async (dir: string) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "project.godot"), "");
    await writeFile(join(dir, "a.gd"), "");
    return runGodotScript(editor, dir, "res://a.gd", { checkOnly: true, exec: godotExecInKesherd(services, dir, "res://a.gd", true, local) });
  };
  const project = join(games, "my game");
  const there = await run(project);
  assert.equal(there.output.split("\n")[0], `--headless --path ${project} --check-only -s res://a.gd`);
  assert.deepEqual(there.errors.map((e) => e.message), ["bad"]);
  assert.equal((await run(join(app, "outside"))).output, "local");
});
