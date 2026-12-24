/** The identity check of engine discovery: made-up install trees, the app's lists against kesherd's. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GodotBridge } from "./godot-bridge.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdData } from "./test-utils.js";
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
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app)) }, stdio: "ignore" });
  t.after(async () => {
    process.env.HOME = oldHome;
    child.kill();
    for (const d of [home, app]) await rm(d, { recursive: true, force: true });
  });
  for (const file of [
    join(app, "engines/godot/Godot_v4.3-stable_linux.x86_64"),
    join(home, "Downloads/Godot_v4.4.1-stable_mono/Godot_v4.4.1-stable_mono_win64.exe"),
    join(home, "Downloads/Godot_v4.4.1-stable_mono/readme.txt"),
    join(home, "Unity/Hub/Editor/6000.0.1f1/Editor/Unity"),
    join(home, "Unity/Hub/Editor/2022.3.10f1/Editor/Unity"),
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
  const unity = findUnityEditors().map((e) => ({ version: e.version, exePath: e.exePath }));
  assert.equal(unity.length, 2);
  assert.deepEqual((await ask("unity")).unity, unity);
});
