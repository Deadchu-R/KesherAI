/** The identity check of game builds: a made-up `unity` and Godot, started by the app and by kesherd. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildCliInKesherd, godotExportInKesherd } from "./kesherd-build.js";
import { askKesherdRoute, type KesherdServices } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";
import { UnityCli, type CliRun } from "./unity-cli.js";
import { godotWebExportArgs, unityWebBuildArgs } from "./web-builds.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// Tells what it was started with, and fails for a project named "bad".
const FAKE = `#!/bin/sh
echo "args: $*"
echo "env: $UNITY_NO_AGENT_HINTS$UNITY_NO_UPDATE_CHECK" >&2
case "$*" in *"/slow "*) sleep 2;; esac
case "$*" in *"/bad "*) exit 3;; esac
`;

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it, and off Linux, where the made-up
// programs are shell scripts).
test("game builds: kesherd starts what the app starts", { skip: !process.env.KESHERD_BIN || process.platform !== "linux" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "kesherd-build home "));
  const app = await mkdtemp(join(tmpdir(), "kesherd-build-app "));
  const games = await mkdtemp(join(tmpdir(), "kesherd-build games "));
  const before = { HOME: process.env.HOME, KESHERD_TOKEN: process.env.KESHERD_TOKEN };
  process.env.HOME = home;
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(app, [games])) }, stdio: "ignore" });
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(async () => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await stopChild(child);
    for (const d of [home, app, games]) await rm(d, { recursive: true, force: true });
  });
  const unity = join(home, ".local/bin/unity");
  const godot = join(app, "engines/godot/Godot_v4.3-stable_linux.x86_64");
  for (const file of [unity, godot]) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, FAKE);
    await chmod(file, 0o755);
  }
  const project = async (dir: string) => {
    await mkdir(join(dir, "ProjectSettings"), { recursive: true });
    await writeFile(join(dir, "project.godot"), "");
    await writeFile(join(dir, "export_presets.cfg"), '[preset.0]\nname="Web"\nplatform="Web"\n');
    return dir;
  };
  const services = { config: { kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } }, paths: { root: app } } as unknown as KesherdServices;
  for (let i = 0; (await askKesherdRoute("/v1/game-engines?engine=godot", app, { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } })) === undefined; i++) {
    assert.ok(i < 50, "kesherd does not answer");
    await new Promise((done) => setTimeout(done, 100));
  }

  const own = new UnityCli();
  let here = 0;
  const cli = buildCliInKesherd(services, (args, ms) => (here++, own.cliRaw(args, ms)));
  const run = (exe: string, args: string[], ms: number): Promise<CliRun> => (here++, new Promise((done) => execFile(exe, args, { timeout: ms }, (err, stdout, stderr) => done({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }))));
  const export_ = godotExportInKesherd(services, run);
  /** What the callers make of a run: the exit code and the log. */
  const seen = (r: CliRun) => ({ code: r.code, log: `${r.stdout}\n${r.stderr}`.trim() });

  const good = await project(join(games, "my game"));
  const bad = await project(join(games, "bad"));
  for (const dir of [good, bad]) {
    const web = join(dir, "Builds/Web");
    for (const args of [unityWebBuildArgs(dir, web), ["build", dir, "--target", "Android", "--output-path", join(app, "night-builds/g/1/My game.apk"), "--timeout", "3600", "--format", "json"]]) {
      const there = seen(await cli(args, 60_000));
      assert.deepEqual(there, seen(await own.cliRaw(args, 60_000)));
      assert.match(there.log, /env: 11$/m);
    }
    const args = godotWebExportArgs(dir, web, "Web");
    await mkdir(web, { recursive: true });
    assert.deepEqual(seen(await export_(godot, args, 60_000)), seen(await run(godot, args, 60_000).then((r) => (here--, r))));
  }
  assert.equal(here, 0, "kesherd started every build");

  // Outside the app's folders kesherd declines, and the app builds itself.
  const outside = await project(join(app, "outside"));
  assert.equal((await cli(unityWebBuildArgs(outside, join(outside, "Builds/Web")), 60_000)).code, 0);
  assert.equal(here, 1);

  // One starter: while kesherd builds a project's target, a second request starts nothing, here or there.
  const slow = await project(join(games, "slow"));
  const args = unityWebBuildArgs(slow, join(slow, "Builds/Web"));
  const first = cli(args, 60_000);
  await new Promise((done) => setTimeout(done, 500));
  const second = await cli(args, 60_000);
  assert.equal(second.code, 1);
  assert.match(second.stdout, /already running/);
  assert.equal((await first).code, 0);
  assert.equal(here, 1);

  // Off: the app's runner, and kesherd is not asked.
  const off = buildCliInKesherd({ config: { kesherd: { enabled: false } }, paths: { root: app } } as unknown as KesherdServices, async () => ({ code: 7, stdout: "here", stderr: "" }));
  assert.equal((await off(args, 1000)).code, 7);
});
