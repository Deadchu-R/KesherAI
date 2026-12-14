/**
 * Kesher Companion: a tiny program that stays running when KesherAI is closed. It shows a tray icon, watches KesherAI
 * (restarts it after a crash: 3 times an hour at most), and offers start / stop / restart / repair / update through a
 * local API and an MCP endpoint (api.ts, mcp.ts). Stage 2 (chat with Claude Code from the phone) is chat.ts.
 *
 * It runs on KesherAI's own program file in Node mode (`ELECTRON_RUN_AS_NODE=1 KesherAI.exe companion\main.js`, see
 * kesher-companion.vbs), so there is no second runtime to ship; it uses Node's own modules only.
 */
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { chmod, readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi, Tickets } from "./api.js";
import { ChatService } from "./chat.js";
import { ClaudeCliRunner, defaultBin, defaultKillTree, defaultSpawn } from "./claude-cli.js";
import { claudeHealth } from "./claude-health.js";
import { commandHandler, type CommandDeps } from "./commands.js";
import { FolderBook, HandoffManager } from "./handoff.js";
import * as platform from "./platform.js";
import { CompanionRemote } from "./remote.js";
import { NATIVE_TRAY_FILE, startTray } from "./tray.js";
import type { ClaudeCliHealth, CommandResult, CompanionStatus, Say, UpdatePhase } from "./types.js";
import { companionFilesChanged, updateKesher } from "./updater.js";
import { Watchdog } from "./watchdog.js";
import { homedir, tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The folder KesherAI's installer calls `resources` (the Companion sits in `resources/companion`). */
const RESOURCES = existsSync(join(HERE, "package.json")) ? dirname(HERE) : join(HERE, "..", "..", "..", "apps", "desktop", "resources");
const LAUNCHER = process.env.KESHER_COMPANION_LAUNCHER ?? join(RESOURCES, "kesher-companion.vbs");
const REPO = "Deadchu-R/KesherAI";
const FIRST_PORT = 47831;
const SAMPLE_MS = 15_000;
/** Below this much free space on the system drive the icon turns amber (an update needs 5 GB). */
const LOW_FREE = 5 * 1024 ** 3;

/** The Companion's own version (the version of the KesherAI release it shipped with). */
async function ownVersion(): Promise<string> {
  for (const p of [join(HERE, "package.json"), join(HERE, "..", "package.json")]) {
    try {
      return (JSON.parse(await readFile(p, "utf8")) as { version: string }).version;
    } catch {
      /* try the next place */
    }
  }
  return "0.0.0";
}

/** Reads the key from `companion.json`, or makes a new one. */
async function loadToken(file: string): Promise<string> {
  try {
    const t = (JSON.parse(await readFile(file, "utf8")) as { token?: unknown }).token;
    if (typeof t === "string" && /^[0-9a-f]{64}$/.test(t)) return t;
  } catch {
    /* none yet */
  }
  return randomBytes(32).toString("hex");
}

/** The hub address KesherAI itself uses (`hub.url` in its config.json), offered when pairing the Companion. */
async function hubUrlOf(root: string): Promise<string | undefined> {
  try {
    const url = (JSON.parse(await readFile(join(root, "config.json"), "utf8")) as { hub?: { url?: unknown } }).hub?.url;
    return typeof url === "string" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a Companion already answers on a port (the single-instance check). */
async function companionOn(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    return ((await r.json()) as { companion?: boolean }).companion === true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const flag = process.argv.indexOf("--autostart");
  if (flag > 0) {
    await platform.setAutostart(process.argv[flag + 1] === "on", LAUNCHER);
    return;
  }
  const version = await ownVersion();
  const root = platform.dataRoot();
  await mkdir(root, { recursive: true });
  const infoFile = join(root, "companion.json");
  const token = await loadToken(infoFile);
  const startedAt = Date.now();
  const watchdog = new Watchdog();
  let update: CompanionStatus["update"] = { phase: "idle" };
  const setPhase = (phase: UpdatePhase, extra: { latest?: string; available?: boolean; error?: Say } = {}) => {
    update = { phase, ...(extra.latest ?? update.latest ? { latest: extra.latest ?? update.latest } : {}), ...(extra.available ?? update.available ? { available: extra.available ?? update.available } : {}), ...(extra.error ? { error: extra.error } : {}) };
  };

  // Claude CLI's health (install + login): checked in the background and cached, so the status never waits for it —
  // once at start, then every 10 minutes (the login changes when the user signs in or out).
  let claude: ClaudeCliHealth | undefined;
  const checkClaude = () => {
    void claudeHealth(process.env.KESHER_CLAUDE_BIN ?? defaultBin())
      .then((h) => (claude = h))
      .catch(() => undefined);
  };
  checkClaude();
  const claudeTimer = setInterval(checkClaude, 10 * 60_000);

  const readStatus = async (): Promise<CompanionStatus> => {
    const health = await platform.askApp(await platform.appPort(root));
    // A running process that does not answer is hung or still starting; the process list is asked only then (it is slower).
    const running = !!health || (await platform.appPids()).length > 0;
    const drive = process.env.SystemDrive ? `${process.env.SystemDrive}\\` : tmpdir();
    const free = await platform.freeBytes(drive).catch(() => undefined);
    return {
      at: Date.now(),
      companion: { version, pid: process.pid, startedAt },
      app: { running, apiAnswering: !!health, ...(health?.version ? { version: health.version } : {}), ...(health?.busy ? { busy: health.busy } : {}) },
      disk: { drive: process.env.SystemDrive ?? "C:", ...(free !== undefined ? { freeBytes: free } : {}), lowForUpdate: free !== undefined && free < LOW_FREE },
      watchdog: watchdog.usage(Date.now()),
      update,
      autostart: await platform.autostartOn(),
      ...(claude ? { claude } : {}),
      system: process.platform,
    };
  };
  const isUp = async () => (await readStatus()).app.running;

  // Stage 2: chat with Claude Code through the official CLI (claude-cli.ts), a short handoff and approved folders (handoff.ts).
  const chat = new ChatService({
    runner: new ClaudeCliRunner({ spawn: defaultSpawn, killTree: defaultKillTree, bin: process.env.KESHER_CLAUDE_BIN ?? defaultBin() }),
    handoff: new HandoffManager(join(root, "companion-handoff.json")),
    folders: new FolderBook(join(root, "companion-folders.json"), async (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true, homedir()),
    notify: (s) => tray?.balloon("Kesher Companion", `${s.he}\n${s.en}`),
  });

  const deps: CommandDeps = {
    chat: (name, arg) => chat.handle(name, arg),
    watchdog,
    now: Date.now,
    status: readStatus,
    startApp: platform.startApp,
    stopApp: () => platform.stopApp(isUp),
    setAutostart: (on) => platform.setAutostart(on, LAUNCHER),
    updateApp: async (): Promise<CommandResult> =>
      updateKesher({
        repo: REPO,
        tmp: tmpdir(),
        currentVersion: async () => (await readStatus()).app.version ?? version,
        fetch,
        free: platform.freeBytes,
        stopApp: () => platform.stopApp(isUp),
        runInstaller: (file) => platform.runInstaller(file, LAUNCHER),
        setPhase,
      }),
  };
  const run = commandHandler(deps);
  // The phone's sealed commands through the hub (remote.ts): polls only once it was paired from the Companion page.
  const remote = new CompanionRemote({ file: join(root, "companion-hub.json"), defaultUrl: () => hubUrlOf(root), run: (name) => run(name) });
  await remote.load();
  remote.start();

  const page = async (file = "companion.html") => {
    for (const p of [join(RESOURCES, "web", file), join(HERE, "..", "..", "..", "apps", "web", "public", file)]) {
      try {
        return await readFile(p, "utf8");
      } catch {
        /* try the next place */
      }
    }
    return undefined;
  };

  // One Companion only: the first free port from FIRST_PORT; a port a Companion already answers on means "already running".
  let port = FIRST_PORT;
  /** One-time tickets for the pages the tray opens (the key never goes into an address). */
  const tickets = new Tickets();
  let server: ReturnType<typeof createApi> | undefined;
  for (; port < FIRST_PORT + 5 && !server; port++) {
    if (await companionOn(port)) return;
    const candidate = createApi({ token, version, status: readStatus, command: run, page, quickPage: () => page("companion-quick.html"), remote, tickets }, port);
    const listening = await new Promise<boolean>((resolve) => {
      candidate.once("error", () => resolve(false));
      candidate.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (listening) server = candidate;
  }
  if (!server) throw new Error("No free port for the Companion.");
  port -= 1;
  // The key file: KesherAI reads it to pass the phone's calls on (its own relay), nothing else should.
  await writeFile(infoFile, JSON.stringify({ port, token, pid: process.pid, version }), { mode: 0o600 });
  await chmod(infoFile, 0o600).catch(() => undefined);

  const act = async (id: string) => {
    if (id === "quit") return shutdown();
    // A one-time ticket in the address, never the key (browser history keeps addresses): api.ts Tickets.
    if (id === "status") return platform.openUrl(`http://127.0.0.1:${port}/#k=${tickets.issue()}`);
    if (id === "quick-chat") return platform.openAppWindow(`http://127.0.0.1:${port}/quick#k=${tickets.issue()}`);
    if (id === "autostart-on" || id === "autostart-off") return void (await run("autostart", id === "autostart-on"));
    const r = await run(id);
    tray?.balloon("Kesher Companion", `${r.say.he}\n${r.say.en}`);
  };
  // The native tray next to the Companion's files (installed), or as cargo builds it (from the source tree).
  const nativeTray = [join(HERE, NATIVE_TRAY_FILE), join(HERE, "..", "native", "target", "release", NATIVE_TRAY_FILE)];
  const tray = await startTray(join(root, "companion"), (id) => void act(id), nativeTray);

  /** Its own files were replaced by an update: start again from the new ones (after closing the port), then leave. */
  let relaunching = false;
  const relaunchIfUpdated = async () => {
    if (relaunching || !companionFilesChanged(version, await ownVersion())) return;
    relaunching = true;
    if (await platform.relaunchSelf(LAUNCHER).catch(() => false)) shutdown();
    else relaunching = false;
  };

  const sample = async () => {
    await relaunchIfUpdated();
    const s = await readStatus();
    tray?.menu(s);
    const a = watchdog.tick(s.app.running, Date.now());
    if (a.kind === "restart") {
      await platform.startApp(true).catch(() => undefined);
      tray?.balloon("Kesher Companion", `KesherAI קרס — מופעל מחדש (${a.attempt}/3)\nKesherAI crashed — restarting (${a.attempt}/3)`);
    } else if (a.kind === "gave-up") {
      tray?.balloon("Kesher Companion", "KesherAI קורס שוב ושוב — הפסקתי לנסות לשעה. אפשר להפעיל ידנית מהתפריט.\nKesherAI keeps crashing — I stopped retrying for an hour. Start it from the menu.");
    }
  };
  const timer = setInterval(() => void sample().catch(() => undefined), SAMPLE_MS);
  void sample().catch(() => undefined);

  const shutdown = () => {
    clearInterval(timer);
    clearInterval(claudeTimer);
    remote.stop();
    tray?.close();
    server?.close();
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(`Kesher Companion could not start: ${(err as Error).message}`);
  process.exit(1);
});
