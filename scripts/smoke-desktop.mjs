#!/usr/bin/env node
/**
 * Packaged-app smoke test: starts the built desktop app (electron-builder's unpacked folder) with an empty data
 * folder, and checks that its server answers /api/health and that it runs in its own process (the utility process,
 * apps/desktop/src/server-host.ts) and not through the in-process fallback. The plain smoke test (smoke.mjs) runs
 * the core with Node only, so it never sees how the packaged app loads the server from app.asar.
 *
 * Runs in the release workflow on Windows before the installer is built. Usage:
 *   node scripts/smoke-desktop.mjs apps/desktop/out/win-unpacked/KesherAI.exe [--allow-fallback]
 */
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const exe = resolve(process.argv[2] ?? "apps/desktop/out/win-unpacked/KesherAI.exe");
const allowFallback = process.argv.includes("--allow-fallback");
const port = 7600 + Math.floor(Math.random() * 300);
// The data folder has a space on purpose: paths with spaces broke Windows commands before.
const data = await mkdtemp(join(tmpdir(), "kesher desktop smoke "));
await writeFile(join(data, "config.json"), JSON.stringify({ port }));
const base = `http://127.0.0.1:${port}`;
const logFile = join(data, "logs", "main.log");
const fails = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) fails.push(what);
};
const readLog = () => readFile(logFile, "utf8").catch(() => "");

// KESHER_DATA_DIR: its own data folder and window profile, and it never shows another running KesherAI.
const child = spawn(exe, [], { stdio: "ignore", env: { ...process.env, KESHER_DATA_DIR: data, KESHER_NO_AUTO_UPDATE: "1" } });
let exited = null;
child.on("exit", (code) => (exited = code ?? -1));
child.on("error", (err) => {
  console.log(`could not start ${exe}: ${err.message}`);
  exited = -1;
});

try {
  let health;
  // The fallback alone may take 15-60 s, so allow 120 s in all.
  for (let i = 0; i < 120 && !health; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (exited !== null) break;
    health = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.json() : undefined), () => undefined);
  }
  check(!!health, "the packaged app starts and its server answers /api/health");
  check(exited === null, `the app is still running (exit code ${exited ?? "none"})`);
  // main.log is written in the background: give it a moment.
  let log = "";
  for (let i = 0; i < 20 && !/separate process (ready|failed|did not)|falling back|inside the window process/.test(log); i++) {
    await new Promise((r) => setTimeout(r, 500));
    log = await readLog();
  }
  const separate = /\[perf\] server: separate process ready/.test(log);
  const fellBack = /falling back|inside the window process/.test(log);
  if (allowFallback) check(separate || fellBack, "main.log says how the server runs");
  else check(separate && !fellBack, "the server runs in its own process (no fallback to the window process)");
  if (health) {
    const page = await fetch(base).then((r) => r.text(), () => "");
    check(/<html/i.test(page), "it serves the interface");
  }
} finally {
  // The app and its utility, GPU and renderer processes.
  if (process.platform === "win32" && child.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else child.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 2000));
}
if (fails.length) {
  const log = await readLog();
  console.log(`\n${fails.length} desktop smoke check(s) failed. main.log (last lines):\n${log.split("\n").slice(-40).join("\n")}`);
}
await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined);
if (fails.length) process.exit(1);
console.log("\nDesktop smoke test passed.");
process.exit(0);
