import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KesherdLauncher, RestartBackoff, findKesherd, kesherdArgs, kesherdCandidates, kesherdEnv, kesherdFileName, newKesherdToken, type KesherdChild } from "./kesherd-launch.js";

test("backoff mirrors the Rust launcher: doubles to 60 s, resets after a healthy run, stops on a crash loop or a clean exit", () => {
  const b = new RestartBackoff();
  const pauses: number[] = [];
  let t = 0;
  for (let i = 0; i < 5; i++) {
    const d = b.onExit(t, t + 10, false);
    assert.equal(d.restart, true);
    if (d.restart) pauses.push(d.afterMs);
    t += 10;
  }
  assert.deepEqual(pauses, [1_000, 2_000, 4_000, 8_000, 16_000]);
  assert.deepEqual(b.onExit(t, t + 10, false), { restart: false, reason: "crash-loop" });

  const h = new RestartBackoff();
  for (let i = 0; i < 4; i++) h.onExit(0, 0, false);
  assert.deepEqual(h.onExit(0, 60_000, false), { restart: true, afterMs: 1_000 });
  assert.deepEqual(new RestartBackoff().onExit(0, 5, true), { restart: false, reason: "finished" });

  const old = new RestartBackoff();
  for (let i = 0; i < 5; i++) old.onExit(0, 0, false);
  assert.equal(old.onExit(700_000, 700_001, false).restart, true, "crashes older than 10 minutes are forgotten");

  const cap = new RestartBackoff({ initialMs: 1_000, maxMs: 60_000, healthyAfterMs: 60_000, crashWindowMs: 1, maxCrashes: 5 });
  let last = 0;
  for (let i = 0; i < 10; i++) {
    const d = cap.onExit(i * 10, i * 10 + 5, false);
    if (d.restart) last = d.afterMs;
  }
  assert.equal(last, 60_000);
});

test("paths: .exe on Windows, the resources folder when installed, target/release in a developer copy", () => {
  assert.equal(kesherdFileName("win32"), "kesherd.exe");
  assert.equal(kesherdFileName("linux"), "kesherd");
  assert.deepEqual(kesherdCandidates({ packaged: true, resourcesPath: "R", root: "X", platform: "win32" }), [join("R", "kesherd", "kesherd.exe"), join("R", "kesherd.exe")]);
  assert.deepEqual(kesherdCandidates({ packaged: false, root: "X", platform: "darwin" }), [join("X", "apps", "kesherd", "target", "release", "kesherd")]);
  assert.deepEqual(kesherdCandidates({ packaged: true, root: "X", platform: "linux" }), []);
});

test("findKesherd: the first file, resolved; nothing when missing", () => {
  const fs = { isFile: (p: string) => p === "b" || p === "c", realpath: (p: string) => `/real/${p}` };
  assert.equal(findKesherd(["a", "b", "c"], fs), "/real/b");
  assert.equal(findKesherd(["a"], fs), undefined);
  const gone = { isFile: () => true, realpath: (p: string) => (p === "a" ? (() => { throw new Error("gone"); })() : p) };
  assert.equal(findKesherd(["a", "b"], gone), "b");
});

test("token, arguments and environment: loopback only, a fresh long token, no old KESHERD_* values", () => {
  const a = newKesherdToken();
  const b = newKesherdToken();
  assert.notEqual(a, b);
  assert.ok(a.length >= 40 && /^[A-Za-z0-9_-]+$/.test(a));
  assert.deepEqual(kesherdArgs(5123), ["--host", "127.0.0.1", "--port", "5123"]);
  const env = kesherdEnv({ PATH: "p", KESHERD_TOKEN: "old", KESHERD_URL: "http://x", kesherd_port: "1", KESHERD_DATA_DIR: "/old" }, "new-token");
  assert.deepEqual(env, { PATH: "p", KESHERD_TOKEN: "new-token" });
  assert.deepEqual(kesherdEnv({ KESHERD_DATA_DIR: "/old" }, "t", "/data/kesherd"), { KESHERD_TOKEN: "t", KESHERD_DATA_DIR: "/data/kesherd" });
});

/** A fake child process. */
class FakeChild extends EventEmitter implements KesherdChild {
  killed = false;
  kill(): boolean {
    this.killed = true;
    return true;
  }
}

function harness(o: { files?: boolean } = {}) {
  const spawned: Array<{ file: string; args: string[]; token?: string; child: FakeChild }> = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const logs: string[] = [];
  let clock = 0;
  let port = 6000;
  let n = 0;
  const l = new KesherdLauncher({
    candidates: ["kesherd"],
    files: { isFile: () => o.files !== false, realpath: (p) => `/bin/${p}` },
    spawn: (file, args, env) => {
      const child = new FakeChild();
      spawned.push({ file, args, token: env.KESHERD_TOKEN, child });
      return child;
    },
    freePort: async () => ++port,
    token: () => `token-${++n}-0123456789abcdef`,
    now: () => clock,
    setTimer: (fn, ms) => (timers.push({ fn, ms }), {}),
    clearTimer: () => undefined,
    log: (line) => logs.push(line),
    env: {},
  });
  return { l, spawned, timers, logs, tick: (ms: number) => (clock += ms) };
}

test("launcher: nothing when the program is missing", async () => {
  const h = harness({ files: false });
  await h.l.start();
  assert.equal(h.l.state, "no-binary");
  assert.equal(h.spawned.length, 0);
  assert.equal(h.l.target(), undefined);
});

test("launcher: starts on loopback with a token in the env, restarts with a new port and token, stops on quit", async () => {
  const h = harness();
  await h.l.start();
  assert.equal(h.l.state, "running");
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0]!.file, "/bin/kesherd");
  assert.deepEqual(h.spawned[0]!.args, ["--host", "127.0.0.1", "--port", "6001"]);
  assert.deepEqual(h.l.target(), { url: "http://127.0.0.1:6001", token: h.spawned[0]!.token });
  await h.l.start();
  assert.equal(h.spawned.length, 1, "a second start while running does nothing");

  h.tick(10);
  h.spawned[0]!.child.emit("exit", 1, null);
  assert.equal(h.l.state, "backing-off");
  assert.equal(h.l.target(), undefined);
  assert.equal(h.timers[0]!.ms, 1_000);
  h.timers[0]!.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(h.l.state, "running");
  assert.equal(h.spawned.length, 2);
  assert.notEqual(h.spawned[1]!.token, h.spawned[0]!.token);
  assert.equal(h.l.restarts, 1);

  h.l.stop();
  assert.equal(h.spawned[1]!.child.killed, true);
  assert.equal(h.l.state, "stopped");
  assert.equal(h.l.target(), undefined);
  h.spawned[1]!.child.emit("exit", null, "SIGTERM");
  assert.equal(h.timers.length, 1, "no restart after a stop");
  for (const line of h.logs) for (const s of h.spawned) assert.ok(!line.includes(s.token!), "the token is never logged");
});

test("launcher: a clean exit is not restarted; a stop during the start spawns nothing", async () => {
  const h = harness();
  await h.l.start();
  h.spawned[0]!.child.emit("exit", 0, null);
  assert.equal(h.l.state, "finished");
  assert.equal(h.timers.length, 0);
  await h.l.start();
  assert.equal(h.spawned.length, 1, "not started again until the setting goes off and on");
  h.l.stop();
  await h.l.start();
  assert.equal(h.spawned.length, 2);

  const g = harness();
  const p = g.l.start();
  g.l.stop();
  await p;
  assert.equal(g.spawned.length, 0);
  assert.equal(g.l.state, "stopped");
});

test("the installer packs kesherd where the app looks for it, and the release workflow builds it there", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { build: { extraResources: { from: string; to: string }[] } };
  const entry = pkg.build.extraResources.find((r) => r.from === "kesherd");
  assert.ok(entry, "kesherd is in extraResources");
  for (const platform of ["win32", "linux"] as const) {
    const looked = kesherdCandidates({ packaged: true, resourcesPath: "res", root: "root", platform });
    assert.ok(looked.includes(join("res", entry.to, kesherdFileName(platform))));
  }
  const release = readFileSync(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.ok(release.includes('OUT="apps/desktop/kesherd/$EXE"'));
});

test("a release cannot leave kesherd out: its step fails the build, and the packed app is checked", async (t) => {
  const release = readFileSync(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  const step = release.slice(release.indexOf("name: Build the background service (kesherd)"), release.indexOf("name: Add the Google and GitHub sign-in clients"));
  assert.ok(step.includes("cargo build") && !step.includes("continue-on-error"));
  assert.ok(release.includes('KESHER_REQUIRE_KESHERD: "1"'));
  const require = createRequire(import.meta.url);
  const config = require("../electron-builder.config.cjs") as { afterPack: unknown };
  const check = require("../require-kesherd.cjs") as { afterPack: unknown; requireKesherd: (resources: string, platform: string) => void };
  assert.equal(config.afterPack, check.afterPack);
  const resources = await mkdtemp(join(tmpdir(), "kesherd-packed-"));
  t.after(() => rm(resources, { recursive: true, force: true }));
  assert.throws(() => check.requireKesherd(resources, "win32"), /not in the installer/);
  await mkdir(join(resources, "kesherd"));
  await writeFile(join(resources, "kesherd", "kesherd.exe"), "program");
  check.requireKesherd(resources, "win32");
  assert.throws(() => check.requireKesherd(resources, "linux"), /not in the installer/);
});
