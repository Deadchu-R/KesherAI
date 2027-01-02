/**
 * Electron main process.
 *
 * The desktop app is deliberately thin: it starts the same core server that
 * `kesher-core` runs from the command line, then shows the web UI in a
 * window. Everything the window can do, a phone or a script can do through
 * the same HTTP API — there is no desktop-only back channel.
 *
 * In development (`KESHER_DEV_URL` set) the window loads the Vite dev
 * server for hot reload; in a packaged build it loads the UI the core
 * server serves from `resources/web`.
 */
import { virtualCamera } from "./virtual-camera.js";
import { app, BaseWindow, BrowserWindow, shell, dialog, ipcMain, powerSaveBlocker, globalShortcut, Tray, Menu, Notification, nativeImage, desktopCapturer, powerMonitor, safeStorage, screen as displays, utilityProcess } from "electron";
import { join, resolve, sep } from "node:path";
import { chmod, copyFile, readFile, rename, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { totalmem, tmpdir } from "node:os";
import { RequestLogGate, checkInstallerFile, installerRejectText } from "./host-guards.js";
import type { KesherServer } from "@kesher/core";
import { SHORTCUTS, agentOverlayView, branding, shortcutKey, toAccelerator, type AgentOverlayFrame, type ShortcutMap, type UpdateWaits } from "@kesher/shared";
import { BrowserPane } from "./browser-pane.js";
import { displaySource } from "./displays.js";
import { addonFile } from "./native-capture.js";
import { controlBar } from "./control-bar.js";
import { agentOverlay } from "./agent-overlay.js";
import { syncEscHotkey, type EscStatus } from "./esc-abort.js";
import { showCursorTrail } from "./cursor-trail.js";
import { nextTrayPoll } from "./tray-poll.js";
import { automationSwitches } from "./user-agent.js";
import { connectComputer, forgetComputer, listComputers, openComputer } from "./computers.js";
import { WORKER_PORT, workerHost } from "./worker.js";
import { companionLauncher, markCompanionForRestart, pidAlive, restartCompanionIfMarked } from "./companion-restart.js";
import { pasteText, readSelection } from "./text-keys.js";
import { startMainLog, watchChildren, watchHeap } from "./main-log.js";
import { randomBytes } from "node:crypto";
import { startSeparateServer, type CoreLink, type WindowHooks } from "./server-child.js";
import { wantSeparateProcess, type HostInit, type HostStatus } from "./server-protocol.js";
import { hybridBox, SERVER_KEY_FILE } from "./server-secrets.js";
import { startAutoUpdate, type AutoUpdateState } from "./auto-update.js";
import { clearInstallStarted, installerVersion, markInstallStarted, startInstallWatch } from "./install-watch.js";
import { InstallerStarter } from "./installer-start.js";
import { destroyWhenIdle, routeOf } from "./idle-window.js";
import { showWhenReady } from "./first-show.js";
import { isBackgroundStart, isRelaunchStart, relaunchArgs, takeLock } from "./single-instance.js";
import { confirmParts, startParts, type ActiveParts } from "./parts-active.js";
import { PARTS_PUBLIC_KEYS } from "./update-keys.js";
import { updateConfirmBox } from "./update-confirm.js";
import { nativeNotes, noteInHebrew } from "./native-notes.js";
import { IPC_CHANNELS } from "./ipc-channels.js";
import { allowPermission, originOf } from "./app-permissions.js";
import { appWindow } from "./window-factory.js";
import { KesherdLauncher, kesherdCandidates } from "./kesherd-launch.js";
import { BackgroundKesherd, engineInKesherd } from "./kesherd-background.js";
import { writeFileSafe, writeFileSafeSync } from "@kesher/shared/replace-file";

/**
 * The project's Google and GitHub sign-in clients. Release builds get it from the
 * repository's secrets (written next to main.js at build time, never in the
 * source); developers can set KESHER_GOOGLE_CLIENT_ID / _SECRET instead.
 */
async function googleClient(): Promise<{ googleClient?: { clientId: string; clientSecret: string }; githubClientId?: string }> {
  let j: { clientId?: string; clientSecret?: string; githubClientId?: string } = {};
  try {
    j = JSON.parse(await readFile(join(import.meta.dirname, "google-client.json"), "utf8")) as typeof j;
  } catch {
    // not a release build
  }
  const google = process.env.KESHER_GOOGLE_CLIENT_ID ? { clientId: process.env.KESHER_GOOGLE_CLIENT_ID, clientSecret: process.env.KESHER_GOOGLE_CLIENT_SECRET ?? "" } : j.clientId ? { clientId: j.clientId, clientSecret: j.clientSecret ?? "" } : undefined;
  // The project's id is built in (branding); a developer's env var still wins.
  const github = process.env.KESHER_GITHUB_CLIENT_ID || branding.github.clientId || j.githubClientId;
  return { ...(google ? { googleClient: google } : {}), ...(github ? { githubClientId: github } : {}) };
}

/** The server, when it runs inside this process (the fallback, the worker); undefined in separate-process mode. */
let server: KesherServer | undefined;
/** The running server, in its own process or in this one (server-child.ts); undefined while none runs here. */
let core: CoreLink | undefined;
/** The local server's port (the default until one runs). */
const corePort = (): number => core?.port() ?? branding.defaultPort;

/**
 * The in-process server as a {@link CoreLink} (the fallback mode and the self-work worker).
 *
 * @param s - The server.
 */
function inProcessLink(s: KesherServer): CoreLink {
  const status = (): HostStatus => {
    const sv = s.services;
    return {
      port: sv.config.port,
      notificationsDesktop: sv.config.notifications.desktop !== false,
      keepAwake: !!sv.config.remote?.enabled && !!sv.config.remote.keepAwake,
      serving: Date.now() - (sv.lastServed?.() ?? 0) < 60_000,
      working: sv.selfWork?.current?.status === "running",
    };
  };
  return {
    separate: false,
    port: () => s.services.config.port,
    status,
    refresh: async () => status(),
    setRestarting: () => {
      s.services.restarting = true;
    },
    roots: async () => [join(s.services.paths.root, "outputs"), ...s.services.library.listConversations().flatMap((c) => (c.workspace ? [c.workspace] : []))],
    devicePeer: async (id) => {
      const p = s.services.devices.peer(id);
      return p ? { url: p.url, token: p.token } : undefined;
    },
    browser: s.services.browser,
    close: () => s.close(),
  };
}

/** The server process's heap limit (and this process's, for the in-process fallback): up to 4 GB, or half of a small computer's memory. */
const heapMb = Math.max(1024, Math.min(4096, Math.floor(totalmem() / 1024 ** 2 / 2)));

/**
 * The key the server process seals new secrets with (server-secrets.ts), itself sealed by safeStorage in the data
 * folder; made once. Undefined where the system has no safeStorage.
 *
 * @param root - The data folder that keeps the key.
 * @param create - Make (or replace) the key when it is missing or unreadable; false only reads (the worker, whose
 *   own window profile cannot open the main app's safeStorage, must never replace the main app's key).
 */
async function serverKey(root: string, create = true): Promise<Buffer | undefined> {
  if (!safeStorage.isEncryptionAvailable()) return undefined;
  const file = join(root, SERVER_KEY_FILE);
  const text = await readFile(file, "utf8").catch(() => "");
  if (text) {
    try {
      const key = Buffer.from(safeStorage.decryptString(Buffer.from(text.trim(), "base64")), "base64");
      if (key.length === 32) return key;
    } catch {
      // sealed on another computer or account: a new key (what it sealed could not be read here anyway)
    }
    if (!create) return undefined;
    await rename(file, `${file}.old`).catch(() => undefined);
  }
  if (!create) return undefined;
  const key = randomBytes(32);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(root, { recursive: true }).catch(() => undefined);
  await writeFileSafe(file, safeStorage.encryptString(key.toString("base64")).toString("base64"), { mode: 0o600 });
  return key;
}

/** The server key once read (secretBox below opens what the server process sealed with it). */
let sealKey: Buffer | undefined;
/** The parts the newest server process started with ("update in parts"), so its health ends their trial. */
let startedParts: ActiveParts | undefined;

/** When the phone last got a picture of a monitor (remote control); 0: never. */
let lastViewed = 0;

/** The app's own kesherd (docs/KESHERD.md), made on first use; only started while `kesherd.enabled` is on. */
let kesherd: KesherdLauncher | undefined;

/** The kesherd launcher (kesherd-launch.ts): looks in the resources folder, or apps/kesherd/target/release. */
function kesherdLauncher(): KesherdLauncher {
  kesherd ??= new KesherdLauncher({
    candidates: kesherdCandidates({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: resourcesDir(), platform: process.platform }),
    dataDir: resolve(kesherDataDir(), "kesherd"),
    log: (line) => mainLog?.(line),
  });
  return kesherd;
}

/** The kesherd that outlives the app (kesherd-background.ts), made on first use. */
let background: BackgroundKesherd | undefined;

/** `taskInbox.engine` is `kesherd` (read when the server starts): then the app's kesherd is the background one. */
let engineKesherd = false;
let backgroundWatch: NodeJS.Timeout | undefined;

function kesherdBackground(): BackgroundKesherd {
  background ??= new BackgroundKesherd({
    dataDir: resolve(kesherDataDir()),
    candidates: kesherdCandidates({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, root: resourcesDir(), platform: process.platform }),
    log: (line) => mainLog?.(line),
  });
  return background;
}

/** The setting went off: the app's kesherd stops, and a background one with it. */
function stopKesherd(): void {
  kesherd?.stop();
  const bg = kesherdBackground();
  void bg.stop("now").finally(() => bg.release());
}

/**
 * The core asks for kesherd only while the setting is on: start it then (nothing when the program is missing) and
 * hand over its address and token, in memory only.
 */
async function kesherdTargetNow(): Promise<{ url: string; token: string } | undefined> {
  if (engineKesherd) return kesherdBackground().ensure();
  const l = kesherdLauncher();
  const fresh = l.state !== "running";
  await l.start();
  // A fresh start: give it a moment to open its port before the first probe.
  if (fresh && l.target()) await new Promise((r) => setTimeout(r, 500));
  return l.target();
}

/** Folder of bundled resources: `resources/` when packaged, the repo when not. */
function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : resolve(import.meta.dirname, "../../..");
}

async function runningCore(port: number): Promise<string | undefined> {
  const url = `http://127.0.0.1:${port}`;
  const health = (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch(() => null)) as { productName?: string } | null;
  if (health?.productName !== branding.productName) return undefined;
  // A developer copy (`pnpm dev`) may run without the built interface.
  const page = await fetch(url, { signal: AbortSignal.timeout(1500) }).catch(() => undefined);
  if (!page?.ok || !page.headers.get("content-type")?.includes("text/html")) {
    throw new Error(`Another ${branding.productName} is already running on port ${port} without its interface (probably the developer version in a command window). Close that window, or restart the computer, and open ${branding.productName} again.`);
  }
  return url;
}

/**
 * Starts the server (or finds one already running).
 *
 * @param inProcess - Run it inside this process even when the separate process is on (it crashed again and again).
 * @returns The server's address.
 */
async function startCore(inProcess = false): Promise<string> {
  // KesherAI is already running (e.g. `pnpm dev` or the browser version): show that one. A separate data folder
  // (KESHER_DATA_DIR, e.g. a test profile with its own port) always starts its own.
  const existing = process.env.KESHER_DATA_DIR ? undefined : await runningCore(branding.defaultPort);
  if (existing) return existing;
  const root = resourcesDir();
  sealKey ??= await serverKey(kesherDataDir()).catch(() => undefined);
  const camera = virtualCamera(app.isPackaged ? process.resourcesPath : join(root, "apps/desktop"), () => `http://127.0.0.1:${corePort()}/#/avatar-feed`);
  // The server in its own process (Settings: server.separateProcess, on by default), so its heavy work never freezes
  // the windows. When it does not become healthy in 15 s, it runs inside this process as before.
  const config = await readFile(join(kesherDataDir(), "config.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => undefined);
  // Without the server key (it could not be written) the server process could not seal new secrets: in-process then.
  // kesherd (docs/KESHERD.md): with the setting on, the app starts it now (nothing happens without its program).
  engineKesherd = engineInKesherd(config);
  const kesherdOn = (config as { kesherd?: { enabled?: unknown } } | undefined)?.kesherd?.enabled === true;
  // kesherd runs plugins with the app's own Node and runner, named in its environment; only with the switch chosen.
  if (kesherdOn && (config as { kesherd?: { owners?: { connectors?: unknown } } }).kesherd?.owners?.connectors === "kesherd") {
    const { kesherdPluginEnv } = await import("@kesher/core");
    Object.assign(process.env, kesherdPluginEnv(kesherDataDir()));
  }
  if (kesherdOn && engineKesherd) {
    void kesherdBackground().ensure();
    // It ends by itself after a drain (an update): the new one starts without waiting to be asked. No config re-read.
    backgroundWatch ??= setInterval(() => void (kesherdBackground().running ? kesherdBackground().ensure() : undefined), 30_000).unref();
  } else {
    if (kesherdOn) void kesherdLauncher().start();
    // One left from an earlier run with the engine in kesherd: it finishes its runs and ends (no record: nothing).
    void kesherdBackground().stop(kesherdOn ? "drain" : "now").then(() => background?.release());
  }
  const keyMissing = safeStorage.isEncryptionAvailable() && !sealKey;
  if (keyMissing) mainLog?.("[perf] server: no server key, so the server runs inside the window process");
  if (!inProcess && wantSeparateProcess(config) && !keyMissing) {
    const t0 = Date.now();
    const r = await startSeparateServer({
      fork: (entry, args, opts) => utilityProcess.fork(entry, args, opts),
      hooks: separateHooks(root, camera),
      heapMb,
      down: (reason) => mainLog?.(`[perf] server: down (${reason}); the window stays and reconnects`),
      gaveUp: (reason) => void fallBackInProcess(reason),
      // "Update in parts": newer server and interface from the data folder, rolled back when they do not start.
      ...(app.isPackaged
        ? {
            parts: () => (startedParts = startParts(kesherDataDir(), app.getVersion(), (line) => mainLog?.(line))),
            ready: () => {
              if (startedParts) confirmParts(kesherDataDir(), startedParts.version);
            },
          }
        : {}),
    });
    if ("link" in r) {
      core = r.link;
      mainLog?.(`[perf] server: separate process (${Date.now() - t0} ms to healthy)`);
      return r.url;
    }
    mainLog?.(`[perf] server: separate process failed (${r.error}); falling back to the server inside the window process`);
  }
  const host = app.isPackaged ? workerHost({ dataDir: kesherDataDir(), version: app.getVersion(), exe: process.execPath, mainUrl: () => `http://127.0.0.1:${corePort()}` }) : undefined;
  // Loaded here, not at the top: if the core cannot load (a broken update), the rescue window still shows.
  const { createKesherServer } = await import("@kesher/core");
  const s = await createKesherServer({
    webDir: app.isPackaged ? join(root, "web") : join(root, "apps/web/dist"),
    lipsyncScript: join(app.isPackaged ? process.resourcesPath : join(root, "tools"), "lipsync", "kesher_lipsync.py"),
    virtualCamera: camera,
    pluginRoots: [join(root, "plugins")],
    // The chat's document tool exports a PDF by printing the document's page (renderPdf below).
    renderPdf: (html) => renderPdf(html),
    // The research loop's notes (research-notify.ts) on this computer: their own icon; other notes keep their own path.
    notify: (n) => researchNote(n),
    ...(await googleClient()),
    // "My day" takes its pictures with Electron's own screen capture (antivirus programs block a script doing it).
    focusApp: () => showWindow(),
    // Health › "KesherAI's memory": every KesherAI process (main, windows, GPU, utilities) with its working set.
    appMetrics: () => app.getAppMetrics(),
    // From the interface or the phone: restart, with a downloaded update installed first.
    restartApp: () => restartApp(),
    // The app's own kesherd, only while `kesherd.enabled` is on: its address and token stay in memory.
    kesherd: { target: () => kesherdTargetNow(), stop: () => stopKesherd(), background: () => kesherdBackground().isRunning(), stopBackground: () => kesherdBackground().stop("now") },
    screen: { idleSec: () => powerMonitor.getSystemIdleTime(), shot: screenShot },
    // Remote control with several monitors: the list and one picture per monitor (Electron's capture).
    displays: monitors(),
    // Keys at rest (S2): connection keys and tokens in config.json are encrypted with Windows' own protection (DPAPI).
    ...(secretBox() ? { secrets: secretBox()! } : {}),
    // Self-work runs in the worker (an installed copy only), so an update never stops it.
    ...(host ? { workerHost: host } : {}),
    // An installed copy updates from the project's GitHub releases: download the installer, run it, quit.
    ...(app.isPackaged
      ? {
          updates: {
            version: app.getVersion(),
            repo: "Deadchu-R/KesherAI",
            install: async (file: string) => {
              // Found by the automatic check: install when the user restarts or quits, not in the middle of their work.
              if (upd.auto) return updateDownloaded(file);
              return runInstaller(file);
            },
          },
        }
      : {}),
  });
  // Each request in the log (a path at most every 30 s), to see what came just before the app was ended.
  const reqGate = new RequestLogGate();
  try {
    s.app.addHook("onRequest", (req, _reply, done) => {
    // The Stremio addon's address holds an app key: never written to the log.
    const path = (req.url.split("?")[0] ?? "").replace(/^\/stremio\/[^/]+/, "/stremio/…");
    if (reqGate.shouldLog(path)) {
      mainLog?.(`request: ${req.method} ${path.slice(0, 120)} from ${req.ip === "127.0.0.1" || req.ip === "::1" ? "this computer" : "outside"}`);
    }
    done();
    });
  } catch {
    // the log is never in the way of starting
  }
  try {
    const url = await s.listen();
    server = s;
    core = inProcessLink(s);
    if (app.isPackaged && !process.env.KESHER_NO_AUTO_UPDATE) startAutoUpdate(() => server?.services.updater, upd, () => !!installers.staged);
    // A self-work run that was working comes back (in a worker of this version), and an older worker moves on.
    host?.watch();
    return url;
  } catch (err) {
    await s.close().catch(() => undefined);
    const other = (err as NodeJS.ErrnoException).code === "EADDRINUSE" ? await runningCore(s.services.config.port) : undefined;
    if (other) return other;
    throw err;
  }
}

/**
 * The separate server process crashed again and again (server-supervisor.ts gave up): the server runs inside this
 * process for the rest of this run, the windows load it again and the browser pane is wired to it.
 *
 * @param reason - Why the supervisor gave up (for main.log).
 */
async function fallBackInProcess(reason: string): Promise<void> {
  if (quitting) return;
  mainLog?.(`[perf] server: separate process kept crashing (${reason}); falling back to the server inside the window process for this run`);
  core = undefined;
  // The pane forwards to the gone process's bridge: made again for the in-process server (its tabs start fresh).
  if (pane) {
    pane.detachWindow();
    pane.destroy();
    pane = undefined;
  }
  try {
    const url = await startCore(true);
    // Same address (the usual case): each window reloads its own page; otherwise it opens the new address.
    const origin = new URL(url).origin;
    for (const w of BrowserWindow.getAllWindows()) {
      const at = w.webContents.getURL();
      if (at.startsWith(`${origin}/`) || process.env.KESHER_DEV_URL) w.webContents.reload();
      else if (at.startsWith("http://127.0.0.1:")) void w.loadURL(url);
    }
    try {
      const p = setupBrowserPane();
      if (p && paneWin && !paneWin.isDestroyed()) p.attachWindow(paneWin);
    } catch (err) {
      console.warn(`[browser pane] ${(err as Error).message}`);
    }
  } catch (err) {
    await rescue(err);
  }
}

/**
 * After an update the new app can start while the old one is still closing: it then shows the old
 * copy's server, which goes away a moment later (the window shows "Failed to fetch" and nothing
 * works). When this app did not start its own server and the one it shows stops answering, it starts
 * its own and reloads the window.
 */
function watchCore(url: string): void {
  if (core || process.env.KESHER_DEV_URL) return;
  let misses = 0;
  // The server said it is busy with a long job (reading an Unreal level): it answers slowly, not never.
  let busy = false;
  const timer = setInterval(() => {
    void fetch(`${url}/api/health`, { signal: AbortSignal.timeout(busy ? 20_000 : 3000) }).then(
      async (r) => {
        misses = r.ok ? 0 : misses + 1;
        busy = r.ok && !!((await r.json().catch(() => null)) as { busy?: string } | null)?.busy;
      },
      () => {
        misses++;
      },
    ).then(async () => {
      if (misses < (busy ? 6 : 2) || core) return;
      clearInterval(timer);
      try {
        const own = await startCore();
        for (const w of BrowserWindow.getAllWindows()) void w.loadURL(own);
        if (!core) watchCore(own);
      } catch (err) {
        await rescue(err);
      }
    });
  }, 4000);
}

// ---------- automatic updates for installed copies ----------
/** What the automatic update check found (auto-update.ts); the separate server process sends its own with an install. */
const upd: AutoUpdateState = { auto: false, notes: [] };
/** Starts installers, and keeps the downloaded one that waits for a restart or quit (installer-start.ts). */
const installers = new InstallerStarter({
  spawn: (file, args) => spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false }),
  log: (line) => mainLog?.(line),
  tell: (reason) => {
    const he = inHebrew();
    void dialog.showMessageBox({ type: "error", title: branding.productName, message: he ? "העדכון לא הופעל" : "The update did not start", detail: he ? `קובץ ההתקנה לא הופעל: ${reason}\nאפשר לנסות שוב ממסך העדכונים.` : `The installer could not start: ${reason}\nTry again from the Updates page.` }).catch(() => undefined);
  },
});
/** The version this app is quitting to install (told to the hub with "going away"), once an install has started. */
let updatingTo: string | undefined;
let refreshTrayMenu: () => void = () => undefined;

/** KesherAI's data folder (the same one the server uses). */
const kesherDataDir = () => process.env.KESHER_DATA_DIR ?? join(app.getPath("home"), `.${branding.appId}`);

/** Before an update's installer closes every KesherAI.exe: notes that Kesher Companion runs, so the new app starts it again. */
const noteCompanion = () => markCompanionForRestart(kesherDataDir(), { alive: pidAlive }).catch(() => false);

/** A note for the next start that this installer ran, so a silent failure is told (install-watch.ts). */
const noteInstall = (file: string) => markInstallStarted(kesherDataDir(), app.getVersion(), installerVersion(file, upd.latestSeen));

/** Runs a downloaded installer: silently on Windows (then the app starts again), opened on a Mac. */
async function runInstaller(file: string): Promise<void | { exited: Promise<number | null> }> {
  if (process.platform === "darwin") {
    // A disk image: open it so the new app can be dragged to Applications.
    const error = await shell.openPath(file);
    if (error) {
      installers.failed(error);
      throw new Error(`The update's installer could not start: ${error}`);
    }
    return;
  }
  if (process.platform === "linux") return linuxUpdate(file);
  await noteCompanion();
  const noted = process.platform === "win32" && app.isPackaged && noteInstall(file);
  // NSIS: /S installs without questions, --force-run opens the new version when done. The exit is told, so a silent
  // failure (the app still the old one) is noticed and the lock is lifted (updates.ts).
  const started = await installers.start(file, process.platform === "win32" ? ["/S", "--force-run"] : []).catch((err: Error) => {
    // Told now: the next start does not tell it again.
    if (noted) clearInstallStarted(kesherDataDir());
    throw err;
  });
  // The new version starts by itself: keep the tunnel so the phone's link keeps working.
  core?.setRestarting();
  updatingTo = upd.latestSeen;
  // Windows: when the app never comes back, a waiting script says so (install-watch.ts).
  if (noted) {
    startInstallWatch({ root: kesherDataDir(), resources: process.resourcesPath, he: inHebrew(), spawn: (cmd, args) => spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false }).on("error", (err) => mainLog?.(`install watch could not start: ${err.message}`)).unref() });
  }
  setTimeout(() => {
    quitting = true;
    app.quit();
  }, 1500);
  return started;
}

/**
 * Linux. Starting the downloaded copy beside the running one did not work: the new copy saw this one still open,
 * gave way and closed, and the next start opened the old copy again (found on a user's PC). So:
 * - An AppImage (APPIMAGE is its path) is replaced by the new one in place, then this app restarts from it.
 * - A .deb install is updated by the system's package tool, which asks for the computer's password in its own
 *   window (pkexec); then this app restarts. Without pkexec, the .deb opens in the system's software installer.
 *
 * @param file - The downloaded AppImage or .deb.
 */
async function linuxUpdate(file: string): Promise<void> {
  const restart = (execPath?: string) => {
    core?.setRestarting();
    updatingTo = upd.latestSeen;
    app.relaunch({ ...(execPath ? { execPath } : {}), args: relaunchArgs(process.argv) });
    quitting = true;
    app.quit();
  };
  const image = process.env.APPIMAGE;
  if (/\.AppImage$/i.test(file) && image) {
    const next = `${image}.new`;
    await copyFile(file, next);
    await chmod(next, 0o755);
    await rename(next, image);
    restart(image);
    return;
  }
  if (/\.deb$/i.test(file)) {
    await new Promise<void>((resolve) => {
      const p = spawn("pkexec", ["dpkg", "-i", file], { stdio: "ignore" });
      p.on("error", () => {
        void shell.openPath(file);
        resolve();
      });
      p.on("exit", (code) => {
        if (code === 0) restart();
        else if (code !== 126 && code !== 127) void shell.openPath(file); // 126: the user closed the password window
        resolve();
      });
    });
    return;
  }
  // An AppImage downloaded for a copy that is not one (it was started from a folder): run the new one alone.
  await chmod(file, 0o755);
  restart(file);
}

/** The language chosen in the interface, as the tray's poll last read it from the core. */
let chosenNoteLang: string | null | undefined;
const inHebrew = () => noteInHebrew(chosenNoteLang, app.getLocale());

function updateDownloaded(file: string): void {
  installers.stage({ file, ...(upd.latestSeen ? { version: upd.latestSeen } : {}) });
  refreshTrayMenu();
  if (Notification.isSupported()) {
    const whatsNew = upd.notes.slice(0, 3).map((l) => `• ${l}`).join("\n");
    const n = new Notification(nativeNotes.updateReady(inHebrew(), branding.productName, upd.latestSeen, whatsNew));
    // Show what changed first (Settings → Updates lists it, with an Update button).
    n.on("click", () => {
      showWindow("/#/settings");
    });
    n.show();
  }
}

/** From the interface or the phone: restart, with a downloaded update installed first. */
function restartApp(): void {
  if (installers.staged) {
    // A failure is logged and shown by the starter; KesherAI keeps running.
    void runInstaller(installers.staged.file).catch((err: Error) => mainLog?.(`restart and update: ${err.message}`));
    return;
  }
  core?.setRestarting();
  app.relaunch({ args: relaunchArgs(process.argv) });
  quitting = true;
  app.quit();
}

/** The whole primary screen ("My day"): full-size PNG, a small JPEG and a tiny bitmap (Electron's own capture; antivirus programs block a script doing it). */
async function screenShot(): Promise<{ png: Buffer; jpeg: Buffer; tiny: Buffer }> {
  const d = displays.getPrimaryDisplay();
  const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
  const [src] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
  if (!src) throw new Error("The screen could not be captured.");
  const img = src.thumbnail;
  const small = img.resize({ width: Math.min(1280, size.width) });
  return { png: img.toPNG(), jpeg: small.toJPEG(55), tiny: img.resize({ width: 32, height: 18 }).toBitmap() };
}

let monitorSource: ReturnType<typeof displaySource> | undefined;
/** Remote control's monitors (list and pictures); lastViewed keeps them awake while the phone watches (the powerSaveBlocker loop). */
function monitors(): ReturnType<typeof displaySource> {
  monitorSource ??= displaySource(displays, (o) => desktopCapturer.getSources(o), process.platform, () => (lastViewed = Date.now()));
  return monitorSource;
}

/**
 * The Electron work the separate server process asks for (server-child.ts).
 *
 * @param root - The resources folder.
 * @param camera - The virtual camera.
 */
function separateHooks(root: string, camera: ReturnType<typeof virtualCamera>): WindowHooks {
  return {
    init: async (): Promise<HostInit> => ({
      webDir: app.isPackaged ? join(root, "web") : join(root, "apps/web/dist"),
      lipsyncScript: join(app.isPackaged ? process.resourcesPath : join(root, "tools"), "lipsync", "kesher_lipsync.py"),
      pluginRoots: [join(root, "plugins")],
      ...(app.isPackaged ? { resourcesPath: process.resourcesPath } : {}),
      ...(await googleClient()),
      version: app.getVersion(),
      packaged: app.isPackaged,
      repo: "Deadchu-R/KesherAI",
      partsKeys: [...PARTS_PUBLIC_KEYS],
      ...(sealKey ? { key: sealKey.toString("base64") } : {}),
      sealing: safeStorage.isEncryptionAvailable(),
      ...(app.isPackaged ? { worker: { dataDir: kesherDataDir(), version: app.getVersion(), exe: process.execPath } } : {}),
      virtualCamera: true,
      idleSec: powerMonitor.getSystemIdleTime(),
      metrics: app.getAppMetrics() as unknown[],
      displays: monitors().list(),
      noAutoUpdate: !!process.env.KESHER_NO_AUTO_UPDATE,
    }),
    unsealLegacy: (blobs) =>
      blobs.slice(0, 500).map((b) => {
        try {
          return safeStorage.decryptString(Buffer.from(b, "base64"));
        } catch {
          return null;
        }
      }),
    renderPdf: (html) => renderPdf(html),
    notify: (n) => researchNote(n),
    focusApp: () => showWindow(),
    restartApp: () => restartApp(),
    screenShot,
    displayCapture: (maxWidth, ids) => monitors().capture(maxWidth, ids),
    displayList: () => monitors().list(),
    viewing: () => monitors().viewing?.(),
    idleSec: () => powerMonitor.getSystemIdleTime(),
    metrics: () => app.getAppMetrics() as unknown[],
    vcam: async (op) => {
      if (op === "status") return camera.status();
      if (op === "install") return camera.install();
      if (op === "start") return camera.start();
      if (op === "stop") return camera.stop();
      throw new Error("Unknown camera action.");
    },
    install: async (req) => {
      // The server process's own update check found it: the same choice as in-process (keep it, or install now).
      // Only an installer the updater downloaded: the server process is separate and may not name any file to run.
      // The temp folder is this process's own (the window never moves its temp to the data drive; the server does).
      const checked = await checkInstallerFile(req.file, tmpdir());
      if (!checked.ok) {
        mainLog?.(`update install refused: ${checked.reason}`);
        throw new Error(installerRejectText(checked.reason, req.file));
      }
      if (req.latestSeen) upd.latestSeen = req.latestSeen;
      if (req.notes.length) upd.notes = req.notes.map(String).slice(0, 50);
      if (req.auto) {
        updateDownloaded(req.file);
        return {};
      }
      const r = await runInstaller(req.file);
      return r ? { exited: r.exited } : {};
    },
    log: (line) => mainLog?.(line),
    kesherdTarget: async () => (await kesherdTargetNow()) ?? null,
    kesherdStop: () => stopKesherd(),
    kesherdBackground: () => kesherdBackground().isRunning(),
    kesherdStopBackground: () => kesherdBackground().stop("now"),
  };
}

/**
 * Electron's safeStorage as a box for secrets, when the system offers it (after the app is ready; on Linux only
 * with a keyring). It also opens what the separate server process sealed with the server key (server-secrets.ts),
 * and keeps sealing with safeStorage, so an older version still reads it.
 */
function secretBox(): { seal(text: string): string; unseal(text: string): string } | undefined {
  if (!safeStorage.isEncryptionAvailable()) return undefined;
  return hybridBox({
    ...(sealKey ? { key: sealKey } : {}),
    legacySeal: (text) => safeStorage.encryptString(text).toString("base64"),
    legacyUnseal: (text) => safeStorage.decryptString(Buffer.from(text, "base64")),
  });
}

// The server may run inside this process (the fallback, the worker). V8's default heap limit was reached on the PC
// (heap 457/467 MB, then the computer powered off), so allow up to 4 GB (or half of a small computer's memory). Must be
// set before the app is ready. The separate server process gets the same limit (server-child.ts).
app.commandLine.appendSwitch("js-flags", `--max-old-space-size=${heapMb}`);
/** `--worker`: the window-less self-work KesherAI (see worker.ts); it has its own profile, so it is not "another window". */
const workerMode = process.argv.includes("--worker");
if (workerMode) app.setPath("userData", join(app.getPath("userData"), "worker"));
// A separate data folder (KESHER_DATA_DIR, e.g. a test profile) gets its own window profile too, so it runs beside
// the everyday KesherAI instead of only focusing it.
else if (process.env.KESHER_DATA_DIR) app.setPath("userData", join(process.env.KESHER_DATA_DIR, "ui"));

/** The app's own log (logs/main.log), once this copy runs. */
let mainLog: ((line: string) => void) | undefined;

// Windows names a notification by the app's model id; without it the toast said "electron.app.KesherAI" (NVDA
// pass, t50). The installer's shortcut carries the same id (package.json build.appId), so toasts say "KesherAI".
if (process.platform === "win32") app.setAppUserModelId("dev.kesherai.app");
// One window: opening KesherAI again focuses the existing window. A copy that does not get the lock quits in
// whenReady below, before it starts a server (single-instance.ts; a start after a relaunch waits for the lock).
/** Whether this copy holds the single-instance lock (a relaunch start may still win it in whenReady below). */
let lockHeld = app.requestSingleInstanceLock();
/** Starts the app's own log, once this copy is the one that runs (only that copy writes it). */
function startLogs(): void {
  mainLog = startMainLog(app, join(process.env.KESHER_DATA_DIR ?? join(app.getPath("home"), `.${branding.appId}`), "logs", "main.log"));
  watchChildren(mainLog);
  void watchHeap(mainLog);
  // Remote control's native capture (docs/REMOTE_CAPTURE.md): this only tells the server process where the addon file is,
  // when this build has one. Nothing is loaded here; the server loads and probes it when the owner switches "Faster
  // capture" on (Settings > Computer > Remote control), and JPEG stays the default.
  const nativeFile = addonFile(process.resourcesPath ?? "", process.platform, process.arch);
  if (existsSync(nativeFile)) process.env.KESHER_NATIVE_ADDON = nativeFile;
  else delete process.env.KESHER_NATIVE_ADDON;
}
if (lockHeld) startLogs();
/** `--headless` (or `--server`): run KesherAI without a window, as a server for the phone and other computers (the tray icon opens the window). */
const headless = process.argv.includes("--headless") || process.argv.includes("--server");

// A background start (Windows autostart, --headless) while a copy runs must not pop its window up.
app.on("second-instance", (_event, argv) => {
  if (!isBackgroundStart(argv)) showWindow();
});

/** Where the window was last time (it opens there again, maximized if it was). */
const windowFile = () => join(app.getPath("userData"), "window.json");
interface WindowState { x?: number; y?: number; width: number; height: number; maximized?: boolean; /** The middle of the window as shown (a maximized window can sit on another monitor than its normal place). */ cx?: number; cy?: number }

/**
 * The last window place, only when it is still on a connected monitor (a
 * monitor that was unplugged must not hide the window off-screen).
 */
function lastWindow(): WindowState | undefined {
  try {
    const w = JSON.parse(readFileSync(windowFile(), "utf8")) as WindowState;
    if (!(w.width >= 600 && w.height >= 400)) return undefined;
    // Maximized: open on the monitor it was maximized on, whatever its normal place was.
    if (w.maximized && w.cx !== undefined && w.cy !== undefined) {
      const d = displays.getAllDisplays().find((x) => w.cx! >= x.bounds.x && w.cx! < x.bounds.x + x.bounds.width && w.cy! >= x.bounds.y && w.cy! < x.bounds.y + x.bounds.height);
      if (d) {
        const width = Math.min(w.width, d.workArea.width);
        const height = Math.min(w.height, d.workArea.height);
        return { width, height, maximized: true, x: d.workArea.x + Math.round((d.workArea.width - width) / 2), y: d.workArea.y + Math.round((d.workArea.height - height) / 2) };
      }
    }
    if (w.x === undefined || w.y === undefined) return { width: w.width, height: w.height, ...(w.maximized ? { maximized: true } : {}) };
    const on = displays.getAllDisplays().some((d) => {
      const a = d.workArea;
      return w.x! + 100 > a.x && w.x! + 100 < a.x + a.width && w.y! + 40 > a.y && w.y! + 40 < a.y + a.height;
    });
    return on ? w : { width: w.width, height: w.height };
  } catch {
    return undefined;
  }
}

/** Keeps the window's place up to date (a moment after it moves or resizes). */
function rememberWindow(win: BrowserWindow): void {
  let timer: NodeJS.Timeout | undefined;
  // Kept from the events: a hidden window (in the tray, or closing for an update) says it is not maximized on Windows,
  // which made KesherAI reopen small on another monitor after an update.
  let maximized = win.isMaximized();
  const save = () => {
    if (win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
    const b = win.getNormalBounds();
    const now = win.getBounds();
    void writeFile(windowFile(), JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized, cx: now.x + Math.round(now.width / 2), cy: now.y + Math.round(now.height / 2) })).catch(() => undefined);
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 800);
  };
  win.on("move", later);
  win.on("resize", later);
  win.on("maximize", () => ((maximized = true), later()));
  win.on("unmaximize", () => ((maximized = false), later()));
  win.on("close", save);
}

/** The app's main window (the lens's "continue in chat" opens there). */
let mainWin: BrowserWindow | undefined;

/** How long the app window stays hidden in the tray before it is closed to free its memory. */
const MAIN_IDLE_MS = 10 * 60_000;
/** The page the app window showed when it was closed for being idle; the next window opens there. */
let idleRoute = "";

/**
 * Whether the hidden app window can be freed: nothing playing or loading, and the page says it holds no work
 * (apps/web page-hold.ts). No answer keeps it.
 *
 * @param win - The app window.
 */
async function mainWindowFree(win: BrowserWindow): Promise<boolean> {
  const wc = win.webContents;
  if (quitting || wc.isLoading() || wc.isCurrentlyAudible() || wc.isDevToolsOpened()) return false;
  const hold = await Promise.race([
    wc.executeJavaScript('typeof window.kesherHold === "function" ? window.kesherHold() : "unknown"') as Promise<unknown>,
    new Promise((done) => setTimeout(done, 5000, "no answer")),
  ]);
  return hold === "";
}

/** The app's address now (the server can come back on another port). */
function appUrl(): string {
  return process.env.KESHER_DEV_URL ?? `http://127.0.0.1:${corePort()}`;
}

/**
 * Makes the app window.
 *
 * @param url - KesherAI's local address.
 * @param route - The page to open on ("/#/…"), or "" for the start page.
 */
async function createWindow(url: string, route = ""): Promise<void> {
  const last = lastWindow();
  const win = new BrowserWindow({
    width: last?.width ?? 1440,
    height: last?.height ?? 900,
    ...(last?.x !== undefined && last.y !== undefined ? { x: last.x, y: last.y } : {}),
    minWidth: 900,
    minHeight: 600,
    title: branding.productName,
    backgroundColor: "#121213",
    // Hidden until the page's first paint (or 3 s at most): no empty frame at start (first-show.ts).
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(import.meta.dirname, "preload.cjs"),
    },
  });
  mainWin = win;
  idleRoute = "";
  destroyWhenIdle(win, {
    ms: MAIN_IDLE_MS,
    canDestroy: () => mainWindowFree(win),
    beforeDestroy: () => {
      idleRoute = routeOf(win.webContents.getURL());
      // The pane's tabs are taken out first: they live on without the window.
      if (paneWin === win) paneWin = undefined;
      pane?.detachWindow();
      mainLog?.("[memory] app window closed after being hidden; it opens again from the tray");
    },
  });
  win.on("closed", () => {
    if (mainWin === win) mainWin = undefined;
  });

  // Web permissions: only what KesherAI's own pages use (app-permissions.ts); the rest is denied and logged once per
  // permission and address, so a feature that needs one more shows up in main.log. The app's addresses are read at each
  // ask: the server can come back on another port (restartCore, watchCore).
  const appOrigins = () => [url, `http://127.0.0.1:${corePort()}`];
  const deniedOnce = new Set<string>();
  const denied = (kind: string, permission: string, from: string | undefined) => {
    const line = `[permissions] denied ${kind} ${permission} for ${originOf(from) || from || "(no address)"}`;
    if (deniedOnce.has(line)) return;
    deniedOnce.add(line);
    mainLog?.(line);
    console.warn(line);
  };
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const ok = allowPermission(permission, details.requestingUrl, appOrigins());
    if (!ok) denied("request", permission, details.requestingUrl);
    callback(ok);
  });
  win.webContents.session.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    const ok = allowPermission(permission, requestingOrigin, appOrigins());
    if (!ok) denied("check", permission, requestingOrigin);
    return ok;
  });

  // Recording a meeting: KesherAI's own page asks for the screen's sound ("loopback": what the call
  // plays) without a picker; the page keeps only the audio. Only for KesherAI's own address.
  win.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    if (!request.securityOrigin || !url.startsWith(new URL(request.securityOrigin).origin)) return callback({});
    void desktopCapturer.getSources({ types: ["screen"] }).then((sources) => {
      const screen = sources[0];
      callback(screen ? { video: screen, audio: "loopback" } : {});
    }, () => callback({}));
  });

  // Links to other sites open in the user's browser, never inside the app. Besides web addresses, only Stremio's
  // own links (a title's page in the Stremio app, `stremio:///detail/…`, and adding the add-on) leave the app.
  // (The checks are written where openExternal is called, so the scanner sees each address checked: scan rule
  // electron-open-external-unchecked.)
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^(https?:\/\/|stremio:\/\/[\w./%:#?=&-]*$)/.test(target)) void shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, target) => {
    if (!target.startsWith(`${url}/`) && target !== url) {
      event.preventDefault();
      // Only web addresses go to the browser, and Stremio's links to its app (never file:, smb: or other schemes).
      if (/^(https?:\/\/|stremio:\/\/[\w./%:#?=&-]*$)/.test(target)) void shell.openExternal(target);
    }
  });

  // Maximizing a hidden window shows it, so the size the person left it at is applied when it is shown.
  void showWhenReady(win, { maximize: !!last?.maximized });
  rememberWindow(win);
  // The browser pane is new: if it cannot start, the app still opens (the model uses the extension, if any).
  try {
    paneWin = win;
    setupBrowserPane()?.attachWindow(win);
    win.on("closed", () => {
      if (paneWin === win) paneWin = undefined;
      pane?.detachWindow();
    });
  } catch (err) {
    console.warn(`[browser pane] ${(err as Error).message}`);
  }

  // Closing the window keeps KesherAI working in the background (chats, downloads, tasks), in the tray.
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
    if (!toldAboutTray && Notification.isSupported()) {
      toldAboutTray = true;
      new Notification(nativeNotes.stillRunning(inHebrew(), branding.productName)).show();
    }
  });

  await win.loadURL(route ? `${url.replace(/\/$/, "")}${route}` : url);
}

/** Whether a chat answers or waits for her now (the tray's status check); the model's browser tabs stay then. */
let chatsRunning = false;

/** KesherAI's own browser pane in the app window (see browser-pane.ts). */
let pane: BrowserPane | undefined;
/** The app window the pane shows in (its tabs and state go to this window's web UI), while one is open. */
let paneWin: BrowserWindow | undefined;

/**
 * Makes KesherAI's browser pane once, without a window (Roee, 29.11 22:52): the phone's remote browser and the model's
 * browser tools work while the app runs in the tray, minimized or `--headless`; the app window attaches to it later
 * (`attachWindow`) and shows the same tabs.
 *
 * @returns The pane, or undefined while the core is not running.
 */
function setupBrowserPane(): BrowserPane | undefined {
  if (pane) return pane;
  const port = core?.port();
  if (!core || !port) return undefined;
  // The core's browser bridge: the object itself in-process, a forwarder to the server process otherwise.
  const bridge = core.browser;
  // `remote`: the owner's phone drives the pane now ("Open the PC's browser"); the pane shows a note.
  const send = () => {
    const win = paneWin;
    if (win && !win.isDestroyed() && pane) win.webContents.send(IPC_CHANNELS.browserState, { ...pane.state(), remote: bridge.driving() });
  };
  bridge.onDriving = send;
  // A switch that marks the app as automated (navigator.webdriver) would make sign-ins fail; KesherAI never sets one.
  const automated = automationSwitches((n) => app.commandLine.hasSwitch(n));
  if (automated.length) mainLog?.(`browser pane: started with ${automated.join(", ")}; web sites can tell the browser is automated`);
  // The browser instances (names, colours, which one the model and the reader use) are kept next to the window state.
  const instancesFile = join(app.getPath("userData"), "browser-instances.json");
  const file = {
    load: () => JSON.parse(readFileSync(instancesFile, "utf8")) as unknown,
    save: (data: unknown) => writeFileSafeSync(instancesFile, JSON.stringify(data, null, 2)),
  };
  const log = (line: string) => console.log(`[remote-browser] ${line}`);
  pane = new BrowserPane(undefined, port, send, { attached: (id, t, painted) => bridge.attachCdpTab(id, t, painted), detached: (id) => bridge.detachCdpTab(id) }, file, log);
  log("browser pane ready in the background (no window needed)");
  const p = pane;
  p.activity = () => ({ driving: !!bridge.driving(), chats: chatsRunning });
  const navWhat = (w: unknown) => (w === "forward" ? "forward" : w === "reload" ? "reload" : w === "stop" ? "stop" : "back");
  const idOf = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : undefined);
  // The model's browser tools and the phone's view of the pane go through the core's browser bridge.
  bridge.attachPane(async (action, a) => {
    if (action === "pane-state") return { ...p.state(), remote: bridge.driving() };
    if (action === "pane-shot") return p.shot();
    if (action === "pane-tap") return p.tap(Number(a.x), Number(a.y));
    if (action === "pane-go") return (await p.userOpen(String(a.url ?? ""), idOf(a.id)), true);
    if (action === "pane-nav") return p.nav(navWhat(a.what), idOf(a.id));
    if (action === "pane-select") return p.select(Number(a.id));
    if (action === "pane-close") return p.close(Number(a.id));
    if (action === "pane-new" && a.private === true) return p.newPrivateTab().id;
    if (action === "pane-new") return p.newTab(undefined, { instance: typeof a.instance === "string" ? a.instance : undefined }).id;
    if (action === "pane-user-tab") return p.userTab(typeof a.instance === "string" ? a.instance : undefined);
    if (action === "pane-frame") return p.frame(Number(a.id), Number(a.width) || 780, a.force === true);
    if (action === "pane-input") return p.input(Number(a.id), (a.ev ?? {}) as Record<string, unknown>);
    if (action === "pane-park") return p.park(idOf(a.id) ?? 0);
    if (action === "pane-read") return p.readFront();
    if (action === "pane-instance") return p.instanceOp(a);
    return p.run(action, a);
  });
  return p;
}

/** How long a helper window stays hidden before it is closed; its key makes it again. */
const HELPER_IDLE_MS = 5 * 60_000;
/** The dictation bar stays loaded longer: making it again costs the first words. */
const DICTATE_IDLE_MS = 10 * 60_000;
const helperIdle = new WeakMap<BrowserWindow, { touch(): void }>();

/** Frees a helper window left hidden (not while it still plays sound, as reading aloud does). */
function freeWhenIdle(win: BrowserWindow, ms = HELPER_IDLE_MS): void {
  helperIdle.set(win, destroyWhenIdle(win, { ms, canDestroy: () => !win.webContents.isCurrentlyAudible() }));
}

let gameWin: BrowserWindow | undefined;

/**
 * Opens the Game Helper over the game (the picture first, so the window is not in it), or hides it when it is in
 * front. It stays on top of borderless and windowed games; exclusive full-screen games hide it until Alt+Tab.
 *
 * @param coreUrl - KesherAI's local address.
 */
async function toggleGameHelper(coreUrl: string): Promise<void> {
  if (gameWin && !gameWin.isDestroyed() && gameWin.isVisible() && gameWin.isFocused()) {
    gameWin.hide();
    return;
  }
  const base = coreUrl.replace(/\/$/, "");
  const r = (await fetch(`${base}/api/game-helper/capture`, { method: "POST", signal: AbortSignal.timeout(30_000) })
    .then((x) => x.json())
    .catch(() => ({}))) as { chatId?: string; file?: string };
  if (!r.chatId) return;
  const area = displays.getDisplayNearestPoint(displays.getCursorScreenPoint()).workArea;
  const width = Math.min(500, Math.round(area.width * 0.42));
  const bounds = { x: area.x + area.width - width - 10, y: area.y + 10, width, height: area.height - 20 };
  if (!gameWin || gameWin.isDestroyed()) {
    gameWin = appWindow({ base, bounds, backgroundColor: "#121213", icon: appIcon() });
    gameWin.setAlwaysOnTop(true, "screen-saver");
    freeWhenIdle(gameWin);
  } else gameWin.setBounds(bounds);
  helperIdle.get(gameWin)?.touch();
  await gameWin.loadURL(`${base}/#/game/${encodeURIComponent(r.chatId)}${r.file ? `/${encodeURIComponent(r.file)}` : ""}`);
  gameWin.show();
  gameWin.focus();
}

let textWin: BrowserWindow | undefined;

/**
 * The Text Helper (as AnythingLLM's Magic Beacon and PopClip, on the user's own models): the key reads the text
 * selected in any app (a Copy, the clipboard put back after), then opens a small window by the mouse with quick
 * actions (summarize, translate, fix, explain, ask) and the answer, which can go back in place of the selection.
 * Pressed again while it is in front, it hides.
 *
 * @param coreUrl - KesherAI's local address.
 */
async function toggleTextHelper(coreUrl: string): Promise<void> {
  if (textWin && !textWin.isDestroyed() && textWin.isVisible() && textWin.isFocused()) {
    textWin.hide();
    return;
  }
  const base = coreUrl.replace(/\/$/, "");
  const text = await readSelection().catch(() => "");
  const r = (await fetch(`${base}/api/text-helper/open`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15_000) })
    .then((x) => x.json())
    .catch(() => ({}))) as { chatId?: string; id?: string };
  if (!r.chatId || !r.id) return;
  const at = displays.getCursorScreenPoint();
  const area = displays.getDisplayNearestPoint(at).workArea;
  const width = Math.min(460, area.width - 20);
  const height = Math.min(600, area.height - 20);
  const bounds = { x: Math.max(area.x + 10, Math.min(at.x + 12, area.x + area.width - width - 10)), y: Math.max(area.y + 10, Math.min(at.y + 12, area.y + area.height - height - 10)), width, height };
  if (!textWin || textWin.isDestroyed()) {
    textWin = appWindow({ base, bounds, backgroundColor: "#121213", icon: appIcon() });
    // Clicking back into the other app puts the helper away, as a popup should.
    textWin.on("blur", () => textWin?.hide());
    freeWhenIdle(textWin);
  } else textWin.setBounds(bounds);
  helperIdle.get(textWin)?.touch();
  await textWin.loadURL(`${base}/#/text/${encodeURIComponent(r.chatId)}/${encodeURIComponent(r.id)}`);
  textWin.show();
  textWin.focus();
}

/** What each global key did when registered: "ok", "taken" (another program has it), or "off". */
let globalKeyState: Record<string, "ok" | "taken" | "off"> = {};
let globalKeysUrl = "";

/**
 * Registers the global keys from Settings → Keyboard (again after a change). A combination another program holds is
 * reported as "taken", so the settings can say so.
 */
async function registerGlobalKeys(): Promise<Record<string, "ok" | "taken" | "off">> {
  const base = globalKeysUrl.replace(/\/$/, "");
  if (!base) return globalKeyState;
  const saved = (await fetch(`${base}/api/settings/keyboard`, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.json())
    .catch(() => ({}))) as { shortcuts?: ShortcutMap };
  const actions: Record<string, () => void> = {
    stopComputer: () => {
      void fetch(`${base}/api/computer/stop`, { method: "POST" }).catch(() => undefined);
      void fetch(`${base}/api/browser/stop`, { method: "POST" }).catch(() => undefined);
      showWindow();
    },
    gameHelper: () => void toggleGameHelper(base),
    textHelper: () => void toggleTextHelper(base),
    dictate: () => void toggleDictation(base),
    screenLens: () => void toggleLens(base),
  };
  globalShortcut.unregisterAll();
  const state: Record<string, "ok" | "taken" | "off"> = {};
  for (const d of SHORTCUTS.filter((x) => x.scope === "global")) {
    const combo = shortcutKey(d.id, saved.shortcuts, process.platform === "darwin");
    if (!combo || !actions[d.id]) {
      state[d.id] = "off";
      continue;
    }
    let ok = false;
    try {
      ok = globalShortcut.register(toAccelerator(combo), actions[d.id]!);
    } catch {
      ok = false;
    }
    state[d.id] = ok ? "ok" : "taken";
  }
  globalKeyState = state;
  return state;
}

// Settings → Keyboard: register the global keys again after a change, and say which ones another program holds.
ipcMain.handle(IPC_CHANNELS.keys, async (event, reload: unknown) => {
  if (!fromApp(event)) return {};
  return reload === true ? await registerGlobalKeys() : globalKeyState;
});

let lensWin: BrowserWindow | undefined;

/**
 * The screen lens (design ScreenLens, like Circle to Search and Click to Do): the key captures the screen the cursor
 * is on, then shows it frozen over that whole display, where she marks a part and picks an action. Pressed again, it closes.
 *
 * @param coreUrl - KesherAI's local address.
 */
async function toggleLens(coreUrl: string): Promise<void> {
  if (lensWin && !lensWin.isDestroyed() && lensWin.isVisible()) {
    lensWin.hide();
    return;
  }
  const base = coreUrl.replace(/\/$/, "");
  // The screen the cursor is on (with several screens), at its full resolution.
  const d = displays.getDisplayNearestPoint(displays.getCursorScreenPoint());
  const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size }).catch(() => []);
  const src = sources.find((x) => x.display_id === String(d.id)) ?? sources[0];
  if (!src) return;
  const r = (await fetch(`${base}/api/lens/shot`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ data: src.thumbnail.toPNG().toString("base64") }), signal: AbortSignal.timeout(15_000) })
    .then((x) => x.json())
    .catch(() => ({}))) as { id?: string };
  if (!r.id) return;
  const bounds = d.bounds;
  if (!lensWin || lensWin.isDestroyed()) {
    lensWin = appWindow({ base, bounds, backgroundColor: "#000000", icon: appIcon(), extra: { resizable: false, movable: false } });
    lensWin.setAlwaysOnTop(true, "screen-saver");
    freeWhenIdle(lensWin);
  } else lensWin.setBounds(bounds);
  helperIdle.get(lensWin)?.touch();
  await lensWin.loadURL(`${base}/#/lens/${encodeURIComponent(r.id)}?overlay=1`);
  lensWin.show();
  lensWin.focus();
}

// The lens window: close itself, or open a chat in the main window ("continue in chat"). Only from the lens window.
ipcMain.handle(IPC_CHANNELS.lens, async (event, cmd: unknown, arg: unknown) => {
  if (!fromApp(event) || !lensWin || lensWin.isDestroyed() || event.sender !== lensWin.webContents) return { error: "Not allowed." };
  lensWin.hide();
  if (cmd === "open" && typeof arg === "string" && /^#\/c\/[\w-]{1,80}$/.test(arg)) {
    if (mainWin && !mainWin.isDestroyed()) {
      // The hash was checked above (a chat id only), so it is safe to set as text.
      await mainWin.webContents.executeJavaScript(`location.hash = ${JSON.stringify(arg)}`).catch(() => undefined);
      mainWin.show();
      mainWin.focus();
    } else showWindow(`/${arg}`);
  }
  return { ok: true };
});

let dictWin: BrowserWindow | undefined;

/**
 * Dictation into any app (as AnythingLLM's Magic Echo, on Whisper on this computer): the key shows a small bar at the
 * bottom of the screen that never takes focus, so the words land where the cursor is. Pressed again, it stops.
 *
 * @param coreUrl - KesherAI's local address.
 */
async function toggleDictation(coreUrl: string): Promise<void> {
  if (dictWin && !dictWin.isDestroyed() && dictWin.isVisible()) {
    dictWin.webContents.send(IPC_CHANNELS.dictateStop);
    return;
  }
  const base = coreUrl.replace(/\/$/, "");
  const area = displays.getDisplayNearestPoint(displays.getCursorScreenPoint()).workArea;
  const width = 360;
  const height = 64;
  const bounds = { x: Math.round(area.x + (area.width - width) / 2), y: area.y + area.height - height - 24, width, height };
  if (!dictWin || dictWin.isDestroyed()) {
    // Never takes the focus (focusable: false): the app being typed in keeps it. Its page opens no links at all.
    dictWin = appWindow({ base, bounds, backgroundColor: "#18181a", icon: appIcon(), openLinks: false, extra: { resizable: false, focusable: false, transparent: false } });
    dictWin.setAlwaysOnTop(true, "screen-saver");
    freeWhenIdle(dictWin, DICTATE_IDLE_MS);
    // The first time: load the bar (it starts listening as it opens). Later presses reuse it, already loaded, so
    // listening starts at once and the first words are not lost (a reload took about a second).
    await dictWin.loadURL(`${base}/#/dictate`);
  } else {
    helperIdle.get(dictWin)?.touch();
    dictWin.setBounds(bounds);
    dictWin.webContents.send(IPC_CHANNELS.dictateStart);
  }
  dictWin.showInactive();
}

// The dictation bar's words: typed where the cursor is (only from that bar's own window).
ipcMain.handle(IPC_CHANNELS.dictateDone, async (event, text: unknown) => {
  if (!fromApp(event) || !dictWin || dictWin.isDestroyed() || event.sender !== dictWin.webContents) return { error: "Not allowed." };
  dictWin.hide();
  if (typeof text !== "string" || !text.trim() || text.length > 20_000) return { pasted: false };
  const pasted = await pasteText(text.trim()).catch(() => false);
  return { pasted };
});

// The Text Helper's "Replace": only its own window may paste into the app behind it.
ipcMain.handle(IPC_CHANNELS.textPaste, async (event, text: unknown) => {
  if (!fromApp(event) || !textWin || textWin.isDestroyed() || event.sender !== textWin.webContents || typeof text !== "string" || !text || text.length > 50_000) return { error: "Not allowed." };
  textWin.hide();
  // Give Windows a moment to bring back the app that had the selection.
  await new Promise((r) => setTimeout(r, 150));
  const pasted = await pasteText(text).catch(() => false);
  return { pasted };
});

ipcMain.handle(IPC_CHANNELS.browser, async (event, cmd: unknown, arg: unknown) => {
  if (!fromApp(event) || !pane) return { error: "Not allowed." };
  try {
    if (cmd === "state") return pane.state();
    if (cmd === "bounds") {
      const b = arg as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
      pane.setBounds(b && [b.x, b.y, b.width, b.height].every((v) => typeof v === "number" && Number.isFinite(v)) ? { x: b.x as number, y: b.y as number, width: b.width as number, height: b.height as number } : null);
      return true;
    }
    if (cmd === "go" && typeof arg === "string" && arg.length < 4000) return (await pane.userOpen(arg), true);
    if (cmd === "nav" && (arg === "back" || arg === "forward" || arg === "reload" || arg === "stop")) return pane.nav(arg);
    if (cmd === "select" && typeof arg === "number") return pane.select(arg);
    if (cmd === "close" && typeof arg === "number") return pane.close(arg);
    if (cmd === "new") return (pane.newTab(), true);
    // A page in a new private tab (fresh in-memory session, cleared on close); http(s) only, checked in the pane.
    if (cmd === "private") return (await pane.openPrivate(arg), true);
    if (cmd === "dismiss") return ((pane.notice = ""), true);
    // Browser instances: add, rename, delete (wipes its sign-ins), use, pick for the model or the reader, Google compatibility.
    if (cmd === "instance" && arg && typeof arg === "object") return await pane.instanceOp(arg as Record<string, unknown>);
    return { error: "Unknown command." };
  } catch (err) {
    return { error: (err as Error).message };
  }
});

let quitting = false;
let toldAboutTray = false;
let tray: Tray | undefined;

/**
 * Shows the app window again (from the tray, a notification, or a second launch).
 *
 * @param route - The page to go to ("/#/…"); else the window stays where it was.
 */
function showWindow(route?: string): void {
  const win = mainWin;
  if (!win || win.isDestroyed()) {
    // Started without a window (--headless), or it was closed for being idle: make it now.
    void createWindow(appUrl(), route ?? idleRoute).catch((err: Error) => mainLog?.(`[window] ${err.message}`));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (route) void win.loadURL(`${appUrl().replace(/\/$/, "")}${route}`);
}

/**
 * Shows a research notification of the core (Gemini research: prompts waiting, a report arrived, one overdue) on this
 * computer, with the research icon; a tap opens the task inbox's Research view. Other notes are not shown here (the tray
 * poll below shows the chat and download ones).
 *
 * @param n - The core's note.
 * @returns Whether it was shown.
 */
function researchNote(n: { title: string; body: string; path?: string; kind?: string }): boolean {
  if (n.kind !== "research" || !Notification.isSupported()) return false;
  const dist = app.isPackaged ? join(resourcesDir(), "web") : join(resourcesDir(), "apps/web/dist");
  const icon = nativeImage.createFromPath(join(dist, "research-note.png"));
  const note = new Notification({ title: n.title, body: n.body, ...(icon.isEmpty() ? {} : { icon }) });
  const path = n.path?.startsWith("#/") ? n.path : "#/task-inbox?research";
  note.on("click", () => {
    showWindow(`/${path}`);
  });
  note.show();
  return true;
}

/**
 * The tray icon: open, what is running, quit. While the window is closed
 * it polls the core and shows a notification when a chat finishes or a
 * download completes, so the user can leave KesherAI working.
 */
function setupTray(coreUrl: string): void {
  const dist = app.isPackaged ? join(resourcesDir(), "web") : join(resourcesDir(), "apps/web/dist");
  const icon = nativeImage.createFromPath(join(dist, "icon-192.png")).resize({ width: 18, height: 18 });
  tray = new Tray(icon);
  tray.setToolTip(branding.productName);
  const base = coreUrl.replace(/\/$/, "");
  let status = "";
  // Always visible on this computer (whoever uses it should know): "My day" recording, and the phone in control.
  let recording = false;
  let phoneInControl = false;
  const post = (path: string, body?: unknown) => void fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).catch(() => undefined);
  /**
   * "Restart and update" from the tray: while work runs, the same named list as the Updates page (update-confirm.ts),
   * with "Wait" (install when free) or "Update now anyway"; nothing running (or the list unreadable): installs at once.
   */
  const askThenUpdate = async () => {
    const file = installers.staged?.file;
    if (!file) return;
    const waits = await fetch(`${base}/api/updates/waiting`, { signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? (r.json() as Promise<UpdateWaits>) : undefined), () => undefined);
    const box = waits ? updateConfirmBox(waits, inHebrew()) : undefined;
    if (box) {
      const { response } = await dialog.showMessageBox(box);
      if (response !== 1) return post("/api/updates/when-free", { on: true });
    }
    await runInstaller(file).catch((err: Error) => mainLog?.(`restart and update: ${err.message}`));
  };
  // The server's Stop first: it takes back what kesherd holds for connectors and does not hand it over again. Then
  // the direct stop, which also works when the server does not answer.
  const stopTasks = async () => {
    await fetch(`${base}/api/kesherd/stop-background`, { method: "POST", signal: AbortSignal.timeout(25_000) }).catch(() => undefined);
    await background?.stop("now");
    refreshTrayMenu?.();
  };
  const menu = () =>
    Menu.buildFromTemplate([
      { label: `Open ${branding.productName}`, click: () => showWindow() },
      ...(status ? [{ label: status, enabled: false }] : []),
      ...(recording ? [{ label: "● My day is recording the screen", enabled: false }, { label: "Pause My day for an hour", click: () => post("/api/journal/pause", { minutes: 60 }) }] : []),
      ...(phoneInControl ? [{ label: "📱 Your phone is controlling this computer", enabled: false }, { label: "Disconnect the phone", click: () => post("/api/remote-desktop/end") }] : []),
      ...(installers.staged ? [{ label: `Restart and update${installers.staged.version ? ` to v${installers.staged.version}` : ""}`, click: () => void askThenUpdate() }] : []),
      // Only with the task engine in kesherd (kesherd-background.ts): it goes on after Quit, so its stop is here.
      ...(background?.running ? [{ label: inHebrew() ? "עצירת משימות הרקע" : "Stop background tasks", click: () => void stopTasks() }] : []),
      { type: "separator" },
      { label: "Quit (stops chats and downloads)", click: () => { quitting = true; app.quit(); } },
    ]);
  tray.setContextMenu(menu());
  tray.on("click", () => showWindow());
  refreshTrayMenu = () => tray?.setContextMenu(menu());

  let running: Record<string, string> = {};
  let downloading = new Set<string>();
  /** One pass; true when something is active (so the loop stays fast). */
  const poll = async (): Promise<boolean> => {
    try {
      chosenNoteLang = await fetch(`${base}/api/ui-lang`).then((r) => (r.ok ? (r.json() as Promise<{ lang: string | null }>).then((j) => j.lang) : chosenNoteLang), () => chosenNoteLang);
      const [activity, jobs, convs] = await Promise.all([
        fetch(`${base}/api/conversations/activity`).then((r) => r.json() as Promise<Record<string, string>>),
        fetch(`${base}/api/downloads`).then((r) => (r.ok ? (r.json() as Promise<Array<{ id: string; status: string; label?: string }>>) : [])),
        fetch(`${base}/api/conversations`).then((r) => r.json() as Promise<Array<{ id: string; title: string }>>),
      ]);
      // Off in Settings → Notifications: no notifications on this computer.
      const hidden = (await core?.refresh())?.notificationsDesktop !== false && !BrowserWindow.getAllWindows().some((w) => w.isVisible() && w.isFocused());
      for (const id of Object.keys(running)) {
        if (!activity[id] && hidden && Notification.isSupported()) {
          const n = new Notification(nativeNotes.chatDone(inHebrew(), convs.find((c) => c.id === id)?.title));
          n.on("click", () => showWindow(`/#/c/${id}`));
          n.show();
        }
        if (activity[id] === "waiting" && running[id] !== "waiting" && hidden && Notification.isSupported()) {
          new Notification(nativeNotes.chatWaiting(inHebrew(), convs.find((c) => c.id === id)?.title)).show();
        }
      }
      const active = new Set(jobs.filter((j) => /^(queued|downloading|verifying)$/.test(j.status)).map((j) => j.id));
      for (const id of downloading) {
        const job = jobs.find((j) => j.id === id);
        if (!active.has(id) && job && job.status === "done" && hidden && Notification.isSupported()) {
          new Notification(nativeNotes.downloadDone(inHebrew(), job.label)).show();
        }
      }
      running = activity;
      chatsRunning = Object.keys(activity).length > 0;
      downloading = active;
      const [day, rd] = await Promise.all([
        fetch(`${base}/api/journal`).then((r) => (r.ok ? (r.json() as Promise<{ settings: { enabled: boolean; pausedUntil?: number } }>) : null)).catch(() => null),
        fetch(`${base}/api/remote-desktop`).then((r) => (r.ok ? (r.json() as Promise<{ active: boolean; display?: string }>) : null)).catch(() => null),
      ]);
      recording = !!day?.settings.enabled && !(day.settings.pausedUntil && day.settings.pausedUntil > Date.now());
      const nowControl = !!rd?.active;
      if (nowControl && !phoneInControl && Notification.isSupported()) new Notification(nativeNotes.phoneControls(inHebrew(), branding.productName)).show();
      phoneInControl = nowControl;
      // Always on top, on the monitor the phone is on (seen even when KesherAI's window is closed).
      controlBar(nowControl, rd?.display, () => {
        post("/api/remote-desktop/end");
        controlBar(false, undefined, () => undefined);
      });
      // The agents' overlay (agent-overlay.ts): the corner pill while something acts on this PC by itself.
      const ao = await fetch(`${base}/api/agent-overlay`).then((r) => (r.ok ? (r.json() as Promise<AgentOverlayFrame>) : undefined)).catch(() => undefined);
      agentOverlay(agentOverlayView(ao, Date.now()), {
        stop: (kind, id) => post("/api/agent-overlay/stop", { kind, id }),
        pause: () => post("/api/agent-overlay/pause-all"),
        setMin: (pcMin) => void fetch(`${base}/api/agent-overlay/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ pcMin }) }).catch(() => undefined),
      });
      const n = Object.keys(activity).length;
      status = [n ? `${n} chat${n > 1 ? "s" : ""} working` : "", active.size ? `${active.size} download${active.size > 1 ? "s" : ""}` : ""].filter(Boolean).join(" · ");
      // Rebuild the tooltip and the menu only when their content changed.
      const tip = [branding.productName, status, recording ? "● recording My day" : "", phoneInControl ? "📱 phone in control" : ""].filter(Boolean).join(" · ");
      const menuKey = JSON.stringify([status, recording, phoneInControl, installers.staged?.version ?? installers.staged?.file ?? "", !!background?.running]);
      if (tip !== shownTip) { tray?.setToolTip(tip); shownTip = tip; }
      if (menuKey !== shownMenuKey) { tray?.setContextMenu(menu()); shownMenuKey = menuKey; }
      return n > 0 || active.size > 0 || nowControl || (!!ao && agentOverlayView(ao, Date.now()).visible);
    } catch {
      // the core is restarting; try again next time
      return true;
    }
  };
  let shownTip = "";
  let shownMenuKey = "";
  let idlePasses = 0;
  let pollTimer: NodeJS.Timeout | undefined;
  const schedulePoll = (delayMs: number) => {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void pollLoop(), delayMs);
  };
  const pollLoop = async () => {
    const next = nextTrayPoll(idlePasses, await poll());
    idlePasses = next.idlePasses;
    schedulePoll(next.delayMs);
  };
  /** Menu or window opened or focused: back to the fast wait, and check soon. */
  const wakePoll = () => {
    const slow = idlePasses > 0;
    idlePasses = 0;
    if (slow) schedulePoll(250);
  };
  tray.on("mouse-enter", wakePoll);
  tray.on("right-click", wakePoll);
  tray.on("click", wakePoll);
  app.on("browser-window-focus", wakePoll);
  app.on("browser-window-created", wakePoll);
  schedulePoll(4000);
  // Esc stops computer control (esc-abort.ts): held only while it acts, let go while the agent presses Esc itself.
  const escLoop = async () => {
    const st = await fetch(`${base}/api/computer/esc`, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? (r.json() as Promise<EscStatus>) : undefined)).catch(() => undefined);
    const held = syncEscHotkey(globalShortcut, st, () => post("/api/computer/esc"));
    // The model cursor's path on the screen (cursor-trail.ts); not awaited, so the Esc key never waits for it.
    if (st?.active) void showCursorTrail(base);
    setTimeout(() => void escLoop(), held || st?.active ? 250 : 1500);
  };
  void escLoop();
}

/**
 * Whether a request to the desktop bridge comes from KesherAI's own window:
 * its main frame, on KesherAI's own address — never a frame inside it
 * (ComfyUI, a plugin page) or a page it was tricked into opening.
 */
function fromApp(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const frame = event.senderFrame;
  const port = core?.port();
  return !!frame && !!port && frame === event.sender.mainFrame && frame.url.startsWith(`http://127.0.0.1:${port}/`);
}

/** Whether a file is somewhere KesherAI's chats write programs: the outputs folder or a code session's folder. */
async function madeByKesher(path: string): Promise<boolean> {
  if (!core) return false;
  const full = resolve(path);
  const roots = (await core.roots().catch(() => [] as string[])).map((r) => resolve(r));
  return roots.some((r) => full === r || full.startsWith(r + sep));
}

// The folder picker for "New code session" and the sync folder setting.
// After a confirm() or alert(): blur and focus the window so its page takes typing again (Electron on Windows).
ipcMain.on(IPC_CHANNELS.refocus, (event, soft: unknown) => {
  if (!fromApp(event)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  // A click into a field while the page had lost the keyboard (`soft`, 18.12) and the window has the system focus:
  // give the page the keyboard only. Blurring the window the user just clicked could hand the foreground to another app.
  if (soft === true && win.isFocused()) {
    event.sender.focus();
    return;
  }
  win.blur();
  win.focus();
  event.sender.focus();
  // Once more after the dialog has fully gone (the first try can land while Windows is still giving focus back).
  setTimeout(() => { if (!win.isDestroyed()) { win.focus(); event.sender.focus(); } }, 120);
});

ipcMain.handle(IPC_CHANNELS.pickFolder, async (event) => {
  if (!fromApp(event)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = win ? await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] }) : await dialog.showOpenDialog({ properties: ["openDirectory"] });
  return result.canceled ? null : (result.filePaths[0] ?? null);
});

// The paper-clip button in a conversation: attach files for the agent to use.
ipcMain.handle(IPC_CHANNELS.pickFiles, async (event) => {
  if (!fromApp(event)) return [];
  const win = BrowserWindow.fromWebContents(event.sender);
  const opts = { properties: ["openFile", "multiSelections"] as Array<"openFile" | "multiSelections"> };
  const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return result.canceled ? [] : result.filePaths;
});

// "Open folder" in a conversation's Files panel. Only folders, never files, so nothing is run.
ipcMain.handle(IPC_CHANNELS.openPath, async (event, path: unknown) => {
  if (!fromApp(event) || typeof path !== "string") return;
  const st = await stat(path).catch(() => undefined);
  if (st?.isDirectory()) await shell.openPath(path);
});

// "Run" on a program the agent built. Only files inside KesherAI's outputs folder or a
// conversation's folder reach here, and only when the user clicks.
ipcMain.handle(IPC_CHANNELS.runFile, async (event, path: unknown) => {
  if (!fromApp(event) || typeof path !== "string" || !(await madeByKesher(path))) return;
  const st = await stat(path).catch(() => undefined);
  if (st?.isFile()) await shell.openPath(path);
});

// After an update: start the app again with the new code.
/** Start with the computer, in the background (no window): `{ on }`, or read it. */
ipcMain.handle(IPC_CHANNELS.startup, (event, on: unknown) => {
  if (typeof on === "boolean" && fromApp(event)) app.setLoginItemSettings({ openAtLogin: on, args: ["--headless"] });
  return app.getLoginItemSettings({ args: ["--headless"] }).openAtLogin;
});

/**
 * Prints a print-ready HTML page to PDF bytes in a hidden window with no scripts (the document tool's "export").
 *
 * @param html - The page (the document's text is the user's or the model's, so nothing in it runs).
 * @returns The PDF, or undefined when printing failed.
 */
async function renderPdf(html: string): Promise<Uint8Array | undefined> {
  const page = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await page.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await page.webContents.printToPDF({ printBackground: true, pageSize: "A4", margins: { marginType: "default" } });
  } catch {
    return undefined;
  } finally {
    page.destroy();
  }
}

/** Saves a chat as a PDF: its print-ready page, printed in a hidden window. */
ipcMain.handle(IPC_CHANNELS.chatPdf, async (event, id: unknown) => {
  if (!fromApp(event) || typeof id !== "string" || !/^[\w-]{1,80}$/.test(id) || !core) return null;
  const page = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    const url = `http://127.0.0.1:${core.port()}/api/conversations/${id}/export?format=html`;
    await page.loadURL(url);
    const pdf = await page.webContents.printToPDF({ printBackground: true, pageSize: "A4", margins: { marginType: "default" } });
    const title = page.getTitle().replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 80) || "chat";
    const parent = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const opts = { defaultPath: join(app.getPath("documents"), `${title}.pdf`), filters: [{ name: "PDF", extensions: ["pdf"] }] };
    const { canceled, filePath } = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
    if (canceled || !filePath) return null;
    await writeFile(filePath, pdf);
    return filePath;
  } finally {
    page.destroy();
  }
});

// Another computer with KesherAI (Settings → Phone → "Connect this app to another computer").
const appIcon = () => join(app.isPackaged ? join(resourcesDir(), "web") : join(resourcesDir(), "apps/web/dist"), "icon-192.png");
ipcMain.handle(IPC_CHANNELS.computers, async (event) => (fromApp(event) ? listComputers() : []));
ipcMain.handle(IPC_CHANNELS.computerConnect, async (event, link: unknown) => (fromApp(event) && typeof link === "string" && link.length < 2000 ? connectComputer(link, appIcon()) : { error: "Not allowed." }));
ipcMain.handle(IPC_CHANNELS.computerOpen, async (event, origin: unknown) => (fromApp(event) && typeof origin === "string" ? openComputer(origin, appIcon()) : { error: "Not allowed." }));
// "My devices" (same Google account): open one of them; the address and token stay in this process.
ipcMain.handle(IPC_CHANNELS.openDevice, async (event, id: unknown) => {
  if (!fromApp(event) || typeof id !== "string" || !core) return { error: "Not allowed." };
  const p = await core.devicePeer(id).catch(() => undefined);
  if (!p) return { error: "That computer is not in My devices any more. Press Check now." };
  return connectComputer(`${p.url.replace(/\/$/, "")}/?token=${encodeURIComponent(p.token)}`, appIcon());
});
ipcMain.handle(IPC_CHANNELS.computerForget, async (event, origin: unknown) => {
  if (fromApp(event) && typeof origin === "string") await forgetComputer(origin);
});

ipcMain.handle(IPC_CHANNELS.restart, (event) => {
  if (!fromApp(event)) return;
  app.relaunch({ args: relaunchArgs(process.argv) });
  app.quit();
});

// "Keep this computer awake while remote access is on" (Settings → Phone).
// Checked every few seconds so the setting applies without a restart.
let awakeBlocker: number | undefined;
let screenBlocker: number | undefined;
setInterval(() => {
  // The server's state as last read (the separate process answers a moment later; the next round uses it).
  void core?.refresh();
  const st = core?.status();
  // Remote access with "keep awake"; also while serving other apps and devices through the API, until a minute after
  // the last request; and while self-work runs (in the worker, which has its own copy of this loop): an overnight run
  // must not stop because Windows went to sleep.
  const want = !!st && (st.keepAwake || st.serving || st.working);
  if (want && awakeBlocker === undefined) awakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
  if (!want && awakeBlocker !== undefined) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = undefined;
  }
  // Remote control: while the phone watches (a picture in the last 30 s) the monitors must not go to sleep, or the
  // capture turns black (docs/REMOTE_CAPTURE.md). The system's own display timer, no driver; released right after.
  const watched = Date.now() - lastViewed < 30_000;
  if (watched && screenBlocker === undefined) screenBlocker = powerSaveBlocker.start("prevent-display-sleep");
  if (!watched && screenBlocker !== undefined) {
    powerSaveBlocker.stop(screenBlocker);
    screenBlocker = undefined;
  }
}, 5000);

app.whenReady().then(async () => {
  if (!lockHeld) {
    // Another copy runs. After a relaunch or an install the old copy may still be closing: wait for its lock.
    lockHeld = await takeLock({ tryLock: () => app.requestSingleInstanceLock(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }, isRelaunchStart(process.argv));
    if (!lockHeld) {
      app.quit();
      return;
    }
    startLogs();
  }
  if (workerMode) {
    // The worker: only the server, for self-work; its models are the main app's.
    try {
      const mainUrl = process.argv.find((a) => a.startsWith("--main-url="))?.slice(11) ?? `http://127.0.0.1:${branding.defaultPort}`;
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(mainUrl)) throw new Error("The worker only works with the KesherAI on this computer.");
      const { createKesherServer } = await import("@kesher/core");
      const mainRoot = process.env.KESHER_MAIN_ROOT ?? join(app.getPath("home"), `.${branding.appId}`);
      // The main app's server key, so the worker also opens what the separate server process sealed.
      sealKey = await serverKey(mainRoot, false).catch(() => undefined);
      server = await createKesherServer({ port: WORKER_PORT, autodetect: false, worker: { mainUrl, mainRoot, version: app.getVersion() }, ...(secretBox() ? { secrets: secretBox()! } : {}) });
      await server.listen();
      core = inProcessLink(server);
    } catch {
      app.exit(1);
    }
    return;
  }
  try {
    const coreUrl = await startCore();
    try {
      setupBrowserPane();
    } catch (err) {
      console.warn(`[browser pane] ${(err as Error).message}`);
    }
    if (!headless) await createWindow(process.env.KESHER_DEV_URL ?? coreUrl);
    watchCore(coreUrl);
    setupTray(coreUrl);
    // Going to sleep or shutting down: tell my other computers and the phone at once, so they show "Sleeping since
    // 21:10" / "Off since 21:10" instead of guessing from a timeout; and when back. Going away to install an update
    // says which version, so the phone and the hub show "restarting for 0.6.N".
    const announce = (state: "asleep" | "awake", off = false) =>
      fetch(`${coreUrl.replace(/\/$/, "")}/api/devices/announce`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state, ...(state === "asleep" ? (updatingTo ? { update: updatingTo } : off ? { off: true } : {}) : {}) }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => undefined);
    // Quitting (closed, or Windows ending the session) and shutting down are "off"; sleep is "asleep".
    announceAway = () => announce("asleep", true);
    powerMonitor.on("suspend", () => void announce("asleep"));
    // Linux and macOS. Windows shutting down, restarting or signing out sends "session-end" to windows instead: a
    // window never shown listens, so it works also while the app window is closed.
    if (process.platform === "win32") new BaseWindow({ show: false, skipTaskbar: true }).on("session-end", () => void announceAway?.());
    powerMonitor.on("shutdown", () => void announce("asleep", true));
    // Back: at once (this computer's own server answers at once), and again a moment later for the computers and the
    // hub that the network, still coming up, missed the first time.
    powerMonitor.on("resume", () => {
      void announce("awake");
      setTimeout(() => void announce("awake"), 5000);
    });
    // After an update: start Kesher Companion again when it ran before the installer closed it.
    const launcher = app.isPackaged ? companionLauncher(process.resourcesPath) : undefined;
    if (launcher) void restartCompanionIfMarked(kesherDataDir(), { alive: pidAlive, launch: () => spawn("wscript.exe", [launcher], { detached: true, stdio: "ignore", windowsHide: true }).unref() }).catch(() => undefined);
    // The global keys (stop computer control, Game / Text helper, dictation), from Settings → Keyboard.
    // Notes on the defaults: Ctrl+Alt+G, not Ctrl+Shift+G (VS Code's Source Control, scan 61); Ctrl+Alt+K, as
    // Cmd+Option+K is a browser's developer console on a Mac; Ctrl+Alt+D, not Alt+Z (NVIDIA's overlay).
    globalKeysUrl = coreUrl;
    await registerGlobalKeys();
  } catch (err) {
    await rescue(err);
  }
  app.on("activate", () => showWindow());
});

/**
 * When KesherAI cannot start: instead of only an error, ways out — get the
 * latest version (a fixed update), reset the settings (kept in a backup) and
 * try again, or open the data folder.
 */
async function rescue(err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  const dataDir = process.env.KESHER_DATA_DIR ?? join(app.getPath("home"), `.${branding.appId}`);
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: `${branding.productName} could not start`,
    message: `${branding.productName} could not start.`,
    detail: `${message.slice(0, 900)}\n\nYour chats and files are safe. What would you like to do?`,
    buttons: ["Download the latest version", "Reset the settings and try again", "Open the data folder", "Quit"],
    defaultId: 0,
    cancelId: 3,
    noLink: true,
  });
  if (response === 0) await shell.openExternal("https://github.com/Deadchu-R/KesherAI/releases/latest");
  if (response === 1) {
    // The next start moves the settings to backups/ (nothing is deleted) under the file's owner lock, which a kesherd
    // may hold (reset.ts), and starts with fresh ones.
    const { requestSettingsReset } = await import("@kesher/core");
    await requestSettingsReset(dataDir);
    app.relaunch({ args: relaunchArgs(process.argv) });
  }
  if (response === 2) await shell.openPath(dataDir);
  quitting = true;
  app.quit();
}

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  // The app's kesherd closes with the app.
  kesherd?.stop();
  // The browser pane outlives its window (it runs in the background for the phone): it closes with the app.
  if (pane) {
    core?.browser.attachPane(undefined);
    pane.destroy();
    pane = undefined;
  }
});

// The window hides instead of closing (see createWindow), so the app keeps working until Quit.
app.on("window-all-closed", () => {
  if (quitting) app.quit();
});

/** Tells my other computers and the phone this one is going away, as "off" (set once the server runs). */
let announceAway: (() => Promise<unknown>) | undefined;

app.on("before-quit", (event) => {
  quitting = true;
  // A downloaded update installs as the app closes (silently on Windows).
  if (process.platform === "win32") {
    installers.startOnQuit(["/S"], ({ file, version }) => {
      updatingTo = version;
      void noteCompanion();
      // Stays when the start fails, so the next start tells that the old version still runs.
      noteInstall(file);
    });
  }
  if (!core) return;
  event.preventDefault();
  // In its own process or in this one: either way it closes (saves, ends tunnels) before the app exits.
  const s = core;
  core = undefined;
  server = undefined;
  // Never hang on the way out (a restart that never came back was seen on the PC): after 10 s, exit anyway, so a
  // relaunch can start the new copy.
  const force = setTimeout(() => app.exit(0), 10_000);
  void Promise.resolve(announceAway?.())
    .finally(() => s.close())
    .finally(() => {
      clearTimeout(force);
      // exit, not quit: seen on the PC, the window stayed open with its server already closed ("The core server is
      // not answering") and the relaunched copy gave way to it. A relaunch asked for earlier still happens.
      app.exit(0);
    });
});
