#!/usr/bin/env node
/**
 * R5 trial (docs/WORK_PARTS.md): measures the packaged Electron app and the Tauri / WebView2 trial shell on the same
 * Windows computer: time from starting the program to a usable window, and memory at rest of all its processes.
 * Runs on a GitHub Windows runner (.github/workflows/r5-trial.yml), after `pnpm build`, `electron-builder --dir` and
 * `cargo build --release`. It stops only the processes it started (the app's own process tree).
 *
 * Usable = the window is visible on the screen AND the page shows its home composer (read over the Chromium debugging
 * protocol, which both apps get in the same way). Usage: node apps/tauri-trial/measure.mjs [runs]
 */
/* global process, console, fetch, setTimeout, clearTimeout, AbortSignal, WebSocket */
import { spawn, execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const root = resolve(import.meta.dirname, "../..");
const RUNS = Number(process.argv[2] ?? 5);
const REST_AT = [30, 60];
// The longest one try at a local port takes: Windows needs seconds to say nothing listens there, which would round every
// time up to that step.
const TRY_MS = 250;
const work = await mkdtemp(join(tmpdir(), "kesher-r5-"));

const APPS = [
  { id: "electron", name: "Electron (today)", exe: join(root, "apps/desktop/out/win-unpacked/KesherAI.exe"), port: 7611, cdp: 9411 },
  { id: "tauri", name: "Tauri trial", exe: join(root, "apps/tauri-trial/target/release/kesher-tauri-trial.exe"), port: 7612, cdp: 9412 },
];

// Prints "<unix ms> <pid>" the first time each process shows a visible window titled with "KesherAI".
const WATCH = `
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class W {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static void Watch() {
    var seen = new HashSet<uint>();
    Console.WriteLine("ready"); Console.Out.Flush();
    while (true) {
      EnumWindows((h, l) => {
        if (!IsWindowVisible(h)) return true;
        var s = new StringBuilder(256); GetWindowText(h, s, 256);
        if (s.ToString().IndexOf("KesherAI") < 0) return true;
        uint pid; GetWindowThreadProcessId(h, out pid);
        if (seen.Add(pid)) { Console.WriteLine(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + " " + pid); Console.Out.Flush(); }
        return true;
      }, IntPtr.Zero);
      System.Threading.Thread.Sleep(20);
    }
  }
}
"@
[W]::Watch()
`;

// All processes with their parent, command line and memory (the private working set is Task Manager's "Memory").
const SAMPLE = `
$mem = @{}
Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $mem[[int]$_.IDProcess] = $_ }
$list = Get-CimInstance Win32_Process | ForEach-Object {
  $m = $mem[[int]$_.ProcessId]
  [pscustomobject]@{
    pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; cmd = [string]$_.CommandLine
    born = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
    privateWs = [long]$m.WorkingSetPrivate; ws = [long]$m.WorkingSet; privateBytes = [long]$m.PrivateBytes
  }
}
ConvertTo-Json -Compress -Depth 3 @($list)
`;

const watchFile = join(work, "watch.ps1");
const sampleFile = join(work, "sample.ps1");
await writeFile(watchFile, WATCH);
await writeFile(sampleFile, SAMPLE);
const ps = (file) => ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file];

const shownAt = new Map();
const watcher = spawn("powershell.exe", ps(watchFile), { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ready, failed) => {
  const t = setTimeout(() => failed(new Error("the window watcher did not start")), 60_000);
  createInterface({ input: watcher.stdout }).on("line", (line) => {
    if (line === "ready") {
      clearTimeout(t);
      ready();
      return;
    }
    const [at, pid] = line.split(" ").map(Number);
    if (!shownAt.has(pid)) shownAt.set(pid, at);
  });
});

function processes() {
  return JSON.parse(execFileSync("powershell.exe", ps(sampleFile), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
}

/** The app's processes: the one we started and everything born from it. */
function tree(all, rootPid, since) {
  const ids = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all)
      if (!ids.has(p.pid) && ids.has(p.ppid) && p.born >= since - 2000) {
        ids.add(p.pid);
        grew = true;
      }
  }
  return all.filter((p) => ids.has(p.pid));
}

const isServer = (p) => p.name.toLowerCase() === "node.exe" || p.cmd.includes("node.mojom.NodeService");

function group(p, rootPid, all) {
  if (p.pid === rootPid) return "shell";
  // The server and whatever it starts (its helpers are the app's own program again in Electron).
  for (let q = p, i = 0; q && q.pid !== rootPid && i < 8; q = all.find((x) => x.pid === q.ppid), i++) if (isServer(q)) return "server";
  if (p.name.toLowerCase() === "msedgewebview2.exe" || (p.name === "KesherAI.exe" && p.cmd.includes("--type="))) return "web engine";
  return "other";
}

/** Short label of a process for the list (no full command lines in the log). */
const label = (p) => [p.name, /--type=([\w-]+)/.exec(p.cmd)?.[1], /--utility-sub-type=([\w.]+)/.exec(p.cmd)?.[1], /([\w-]+\.[cm]?js)\b/.exec(p.cmd)?.[1]].filter(Boolean).join(" ");

const MB = (b) => b / 1024 / 1024;

function measure(rootPid, since) {
  const all = processes();
  const mine = tree(all, rootPid, since);
  const sum = (list, k) => MB(list.reduce((n, p) => n + p[k], 0));
  const out = { privateWs: sum(mine, "privateWs"), ws: sum(mine, "ws"), privateBytes: sum(mine, "privateBytes"), processes: mine.length };
  for (const g of ["shell", "web engine", "server", "other"]) out[g] = sum(mine.filter((p) => group(p, rootPid, mine) === g), "privateWs");
  const inTree = new Set(mine.map((p) => p.pid));
  out.strayWebViews = all.filter((p) => p.name.toLowerCase() === "msedgewebview2.exe" && !inTree.has(p.pid) && p.born >= since).length;
  out.list = mine.map((p) => `${label(p)}: ${MB(p.privateWs).toFixed(0)} MB`);
  out.pids = mine.map((p) => p.pid);
  return out;
}

const UI_READY = `(() => {
  const box = document.querySelector("#main-content textarea");
  return !document.querySelector("[data-boot-wait]") && !!box && box.getBoundingClientRect().width > 0;
})()`;

/** Waits until the app's page shows its home composer; returns the time, or throws with what the page did show. */
async function uiReady(app, deadline) {
  const base = `http://127.0.0.1:${app.port}`;
  let ws;
  let id = 0;
  const waiting = new Map();
  const call = (expression) =>
    new Promise((done) => {
      const n = ++id;
      waiting.set(n, done);
      ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
      setTimeout(() => done(undefined), 5000).unref();
    });
  try {
    while (Date.now() < deadline) {
      if (!ws) {
        const targets = await fetch(`http://127.0.0.1:${app.cdp}/json/list`, { signal: AbortSignal.timeout(TRY_MS) }).then((r) => r.json(), () => []);
        const page = targets.find((t) => t.type === "page" && t.url.startsWith(base));
        if (page) {
          const socket = new WebSocket(page.webSocketDebuggerUrl);
          const open = await new Promise((done) => {
            socket.onopen = () => done(true);
            socket.onerror = () => done(false);
          });
          if (open) {
            ws = socket;
            ws.onmessage = (e) => {
              const m = JSON.parse(e.data);
              waiting.get(m.id)?.(m.result?.result?.value);
              waiting.delete(m.id);
            };
          }
        }
      }
      if (ws && (await call(UI_READY)) === true) return Date.now();
      await sleep(50);
    }
    const seen = ws ? await call(`location.href + " | " + document.body.innerText.slice(0, 300)`) : "no page on the debugging port";
    throw new Error(`${app.name}: the interface did not become usable (${seen})`);
  } finally {
    ws?.close();
  }
}

function stop(pids) {
  for (const pid of pids) {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // already gone
    }
  }
}

async function dataDir(app) {
  const data = join(work, app.id);
  await rm(data, { recursive: true, force: true });
  const { mkdir } = await import("node:fs/promises");
  await mkdir(data, { recursive: true });
  // No engine download in the background: it would differ from run to run.
  await writeFile(join(data, "config.json"), JSON.stringify({ port: app.port, engines: { autoInstall: false } }));
  return data;
}

/** One start of one app: times, then (unless `warmUp`) memory at rest. */
async function run(app, data, warmUp = false) {
  const env = {
    ...process.env,
    KESHER_DATA_DIR: data,
    KESHER_NO_AUTO_UPDATE: "1",
    KESHER_TRIAL_ROOT: root,
    KESHER_TRIAL_PORT: String(app.port),
    KESHER_TRIAL_NODE: process.execPath,
    KESHER_TRIAL_CDP: String(app.cdp),
  };
  const started = Date.now();
  const child = spawn(app.exe, app.id === "electron" ? [`--remote-debugging-port=${app.cdp}`] : [], { stdio: ["ignore", "ignore", "pipe"], env });
  // Kept for a failure: a panic of the trial shell says why.
  let errors = "";
  child.stderr.on("data", (d) => (errors = (errors + d).slice(-2000)));
  let spawnError;
  child.on("error", (err) => (spawnError = err));
  let pids = [child.pid];
  try {
    let healthyAt;
    const health = (async () => {
      while (!healthyAt && Date.now() < started + 90_000) {
        const ok = await fetch(`http://127.0.0.1:${app.port}/api/health`, { signal: AbortSignal.timeout(TRY_MS) }).then((r) => r.ok, () => false);
        if (ok) healthyAt = Date.now();
        else await sleep(50);
      }
    })();
    const usableUi = await uiReady(app, started + 120_000);
    await health;
    while (!shownAt.has(child.pid) && Date.now() < usableUi + 10_000) await sleep(50);
    const shown = shownAt.get(child.pid);
    shownAt.delete(child.pid);
    if (spawnError) throw spawnError;
    if (!shown) throw new Error(`${app.name}: the page was ready but no visible window was seen`);
    const usable = Math.max(usableUi, shown);
    const result = { healthy: healthyAt - started, window: shown - started, ui: usableUi - started, usable: usable - started, rest: {} };
    if (warmUp) {
      // The first-run welcome is closed for good, so the measured starts are a normal day's start.
      await fetch(`http://127.0.0.1:${app.port}/api/onboarding`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ done: true, simple: true }) }).then((r) => {
        if (!r.ok) throw new Error(`${app.name}: could not close the welcome (${r.status})`);
      });
      await sleep(15_000);
      pids = tree(processes(), child.pid, started).map((p) => p.pid);
    } else {
      for (const s of REST_AT) {
        await sleep(Math.max(0, usable + s * 1000 - Date.now()));
        const m = measure(child.pid, started);
        pids = m.pids;
        delete m.pids;
        result.rest[s] = m;
      }
    }
    return result;
  } catch (err) {
    const answering = await fetch(`http://127.0.0.1:${app.port}/api/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
    const mine = tree(processes(), child.pid, started);
    const why = [err.message, `server answering: ${answering}; window seen: ${shownAt.has(child.pid)}; exit code: ${child.exitCode}`, `processes: ${mine.map((p) => `${label(p)}${p.cmd.includes(`--remote-debugging-port=${app.cdp}`) ? " (debug port)" : ""}`).join(", ")}`, errors].join("\n");
    pids = mine.map((p) => p.pid);
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=R5::${why.replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A")}`);
    throw new Error(why, { cause: err });
  } finally {
    // The root first (with its tree), then anything of it that outlived it.
    stop([child.pid, ...pids.filter((p) => p !== child.pid)]);
    await sleep(3000);
  }
}

const results = {};
const first = {};
const dirs = {};
const notes = [];
try {
  for (const app of APPS) {
    await stat(app.exe);
    dirs[app.id] = await dataDir(app);
    first[app.id] = await run(app, dirs[app.id], true);
    results[app.id] = [];
    console.log(`${app.name}: first start (new profile) usable in ${first[app.id].usable} ms`);
  }
  for (let i = 0; i < RUNS; i++) {
    for (const app of i % 2 ? [...APPS].reverse() : APPS) {
      const r = await run(app, dirs[app.id]);
      results[app.id].push(r);
      console.log(`run ${i + 1} ${app.name}: usable ${r.usable} ms, private working set ${r.rest[60].privateWs.toFixed(0)} MB (${r.rest[60].processes} processes)`);
    }
  }
  const log = await readFile(join(dirs.electron, "logs", "main.log"), "utf8").catch(() => "");
  notes.push(/separate process ready/.test(log) ? "Electron ran its server in its own utility process." : "WARNING: main.log does not say the Electron server ran in its own process.");
} finally {
  watcher.kill();
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const cell = (values) => `${median(values).toFixed(0)} (${Math.min(...values).toFixed(0)}-${Math.max(...values).toFixed(0)})`;
const rows = [
  ["Server answers /api/health, ms", (r) => r.healthy],
  ["Window visible, ms", (r) => r.window],
  ["Usable window (visible + composer), ms", (r) => r.usable],
  ...REST_AT.flatMap((s) => [
    [`At rest ${s} s: private working set, all processes, MB`, (r) => r.rest[s].privateWs],
    [`At rest ${s} s: working set sum (shared pages counted twice), MB`, (r) => r.rest[s].ws],
    [`At rest ${s} s: private bytes (commit), MB`, (r) => r.rest[s].privateBytes],
    [`At rest ${s} s: processes`, (r) => r.rest[s].processes],
  ]),
  ...["shell", "web engine", "server", "other"].map((g) => [`At rest 60 s, private working set: ${g}, MB`, (r) => r.rest[60][g]]),
];
const table = [
  `| Median of ${RUNS} runs (min-max) | ${APPS.map((a) => a.name).join(" | ")} |`,
  `|---|${APPS.map(() => "---|").join("")}`,
  ...rows.map(([title, get]) => `| ${title} | ${APPS.map((a) => cell(results[a.id].map(get))).join(" | ")} |`),
  `| First start, new profile (1 run), ms | ${APPS.map((a) => first[a.id].usable).join(" | ")} |`,
].join("\n");
const lists = APPS.map((a) => `${a.name}, run 1, 60 s (private working set): ${results[a.id][0].rest[60].list.join("; ")}`);
notes.push(`Runner: ${process.env.ImageOS ?? "?"} ${process.env.ImageVersion ?? ""}, server Node for the trial ${process.version}.`);
notes.push(`WebView2 processes outside the app's tree: ${Math.max(...results.tauri.map((r) => r.rest[60].strayWebViews))}.`);
for (const a of APPS) notes.push(`${a.name} program file: ${MB((await stat(a.exe)).size).toFixed(1)} MB.`);
const report = [table, "", ...lists, "", ...notes].join("\n");
console.log(`\n${report}`);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
// An annotation too: it can be read with the REST API without downloading the log.
if (process.env.GITHUB_ACTIONS) console.log(`::notice title=R5 results::${report.replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A")}`);
await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined);
