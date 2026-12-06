/**
 * The command handler: what "open / start / stop / restart / repair / update KesherAI" do. The tray menu, the status
 * page, the phone (through the hub or KesherAI's proxy) and Claude (MCP) all end here, so a command means the same
 * everywhere and the rules live in one place. Everything it touches comes in through {@link CommandDeps}, so the tests
 * run it without processes.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appExe, dataRoot, freeBytes, startupState } from "./platform.js";
import { COMMANDS, type CommandName, type CommandResult, type CompanionStatus, type Say } from "./types.js";
import type { Watchdog } from "./watchdog.js";

/** How long the watchdog stays quiet while a restart or an update takes KesherAI down on purpose. */
export const HOLD_MS = 5 * 60_000;

/** What the commands need from the computer. */
export interface CommandDeps {
  watchdog: Watchdog;
  now: () => number;
  /** Reads the whole status (process, API, version, disk, update, autostart). */
  status: () => Promise<CompanionStatus>;
  /** Starts KesherAI (`headless`: no window, as the watchdog does). */
  startApp: (headless: boolean) => Promise<void>;
  /** Closes KesherAI (kindly first, by force after a few seconds). */
  stopApp: () => Promise<void>;
  /** Looks for a newer version, downloads it, checks it, closes KesherAI and installs it. */
  updateApp: () => Promise<CommandResult>;
  /** Turns "start with Windows" on or off. */
  setAutostart: (on: boolean) => Promise<void>;
  /** The chat with Claude Code (chat.ts `ChatService.handle`): its commands never wait for the others. */
  chat: (name: ChatCommandName, arg: unknown) => Promise<CommandResult>;
}

/** The commands that belong to the chat (stage 2). */
export const CHAT_COMMANDS = ["chat", "chat-state", "chat-approve", "chat-stop", "folders"] as const;
/** One of {@link CHAT_COMMANDS}. */
export type ChatCommandName = (typeof CHAT_COMMANDS)[number];
const isChatCommand = (n: CommandName): n is ChatCommandName => (CHAT_COMMANDS as readonly string[]).includes(n);

const say = (en: string, he: string): Say => ({ en, he });

/** What one "repair" found while checking the computer (the routine itself never throws). */
export interface RepairReport {
  /** Lock files whose recorded process id is gone, so their lock was left behind by a crash. */
  staleLocks: string[];
  /** SQLite files checked and their answer (`ok` = the file is sound). */
  dbFiles: Array<{ file: string; ok: boolean; detail: string }>;
  /** Runtime paths that are missing or unreachable. */
  paths: Array<{ path: string; detail: string }>;
  /** True when nothing was found wrong. */
  clean: boolean;
}

/** A lock file that records which process holds it (`{ pid }`, written next to what it locks). */
interface LockFile {
  pid: unknown;
}

/** Whether a process id is alive: on Windows only, since this Companion is a Windows tray program. */
function processAlive(pid: number): boolean {
  if (process.platform !== "win32") return true; // unknown elsewhere: never remove a lock we are not sure of
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Removes the stale SQLite journal files (`-wal`, `-shm`) an unclean shutdown leaves beside a database. */
async function cleanJournal(file: string, stale: string[]): Promise<void> {
  for (const tail of ["-wal", "-shm"]) {
    const side = `${file}${tail}`;
    if (!existsSync(side)) continue;
    await rm(side, { force: true }).then(
      () => stale.push(side),
      () => undefined,
    );
  }
}

/** Runs `PRAGMA integrity_check` on one SQLite file through `node:sqlite` (read-only, so repair never changes data). */
async function checkSqlite(file: string): Promise<{ file: string; ok: boolean; detail: string }> {
  let db: { prepare(sql: string): { get(): unknown }; close(): void } | undefined;
  try {
    const sqlite = (await import("node:sqlite")) as unknown as { DatabaseSync: new (path: string, options?: object) => unknown };
    db = new sqlite.DatabaseSync(file, { readOnly: true }) as typeof db;
    const row = db!.prepare("PRAGMA integrity_check").get() as Record<string, unknown> | undefined;
    const first = row ? String(Object.values(row)[0] ?? "") : "";
    return { file, ok: first === "ok", detail: first === "ok" ? "ok" : first || "no answer" };
  } catch (err) {
    return { file, ok: false, detail: (err as Error).message };
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * The one-click repair routine: clears stale lock files, validates the local SQLite databases and reports the
 * runtime paths it depends on. It only reports — it never deletes a lock whose process is still alive, and a broken
 * database is named, not repaired.
 *
 * @returns What was found (never throws, so pressing Repair always answers).
 */
export async function repairRoutine(): Promise<RepairReport> {
  const report: RepairReport = { staleLocks: [], dbFiles: [], paths: [], clean: true };
  const root = dataRoot();

  // Lock files: only the ones naming their holder's process id, so a live lock is never touched.
  try {
    for (const name of await readdir(root)) {
      if (!name.endsWith(".lock")) continue;
      const file = join(root, name);
      let lock: LockFile | undefined;
      try {
        lock = JSON.parse(await readFile(file, "utf8")) as LockFile;
      } catch {
        continue; // not ours to judge
      }
      const pid = typeof lock.pid === "number" ? lock.pid : Number(lock.pid);
      if (!Number.isInteger(pid) || pid <= 0 || processAlive(pid)) continue;
      await rm(file, { force: true }).then(
        () => report.staleLocks.push(name),
        () => undefined,
      );
    }
  } catch {
    // data folder unreadable: reported below as a path problem
  }

  // SQLite state: every database in the data folder, read-only.
  try {
    for (const name of await readdir(root)) {
      if (!name.endsWith(".db")) continue;
      const file = join(root, name);
      report.dbFiles.push(await checkSqlite(file));
      await cleanJournal(file, report.staleLocks);
    }
  } catch {
    /* covered by the path checks below */
  }

  // Runtime paths: the data folder, this program and the app the Companion starts, plus a drive with room to work.
  const checks = [
    { path: root, detail: existsSync(root) ? "exists" : "missing" },
    { path: appExe(), detail: existsSync(appExe()) ? "exists" : "missing" },
    { path: tmpdir(), detail: existsSync(tmpdir()) ? "exists" : "missing" },
  ];
  for (const c of checks) if (c.detail !== "exists") report.paths.push(c);
  try {
    const boot = await startupState();
    if (boot.on && !boot.targetExists) report.paths.push({ path: boot.target, detail: "start with Windows points at a file that no longer exists" });
  } catch {
    /* diagnostics never fail the repair */
  }
  try {
    const free = await freeBytes(root);
    if (free < 5 * 1024 ** 3) report.paths.push({ path: root, detail: `low on space: ${Math.round(free / 1024 ** 2)} MB free` });
  } catch {
    /* not a failure on every platform */
  }

  report.clean = !report.staleLocks.length && !report.dbFiles.some((d) => !d.ok) && !report.paths.length;
  return report;
}

/** The repair report as one message in both languages (shown with whatever the repair itself did). */
export function repairReportText(r: RepairReport): Say {
  const broken = r.dbFiles.filter((d) => !d.ok);
  const en = [
    r.clean ? "Everything checked out." : "",
    r.staleLocks.length ? `Cleared ${r.staleLocks.length} stale lock file(s).` : "",
    r.dbFiles.length ? `${r.dbFiles.length} database(s) verified${broken.length ? `, ${broken.length} broken: ${broken.map((d) => d.file).join(", ")}` : ""}` : "",
    r.paths.length ? `Path problems: ${r.paths.map((p) => `${p.path} (${p.detail})`).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const he = [
    r.clean ? "הכול תקין." : "",
    r.staleLocks.length ? `נוקו ${r.staleLocks.length} קובצי נעילה ישנים.` : "",
    r.dbFiles.length ? `${r.dbFiles.length} מסד/י נתונים אומתו${broken.length ? `, ${broken.length} פגומים: ${broken.map((d) => d.file).join(", ")}` : ""}` : "",
    r.paths.length ? `בעיות בנתיבים: ${r.paths.map((p) => `${p.path} (${p.detail})`).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return say(en, he);
}

/** Whether a name from outside is one of the commands. */
export function isCommand(name: unknown): name is CommandName {
  return typeof name === "string" && (COMMANDS as readonly string[]).includes(name);
}

/**
 * A handler that runs one command at a time (a second one while the first runs is told to wait, so "update" and
 * "restart" pressed together never fight over the same process).
 *
 * @param d - What the commands need.
 * @returns The function that runs a command by name, with its optional argument.
 */
export function commandHandler(d: CommandDeps): (name: unknown, arg?: unknown) => Promise<CommandResult> {
  let running = false;
  return async (name, arg) => {
    if (!isCommand(name)) return { ok: false, say: say("Unknown command.", "פקודה לא מוכרת.") };
    // Reading the status never conflicts with a running command.
    if (name === "status") return { ok: true, say: say("Status read.", "המצב נקרא."), status: await d.status() };
    // The chat answers at once (it works in the background) and is never blocked by an update or a restart.
    if (isChatCommand(name)) return d.chat(name, arg).catch((err: Error) => ({ ok: false, say: say(`Failed: ${err.message}`, `נכשל: ${err.message}`) }));
    if (running) return { ok: false, say: say("Another command is still running; try again in a moment.", "פקודה אחרת עדיין רצה; נסו שוב בעוד רגע.") };
    running = true;
    try {
      const r = await run(d, name, arg);
      return { ...r, status: await d.status() };
    } catch (err) {
      return { ok: false, say: say(`Failed: ${(err as Error).message}`, `נכשל: ${(err as Error).message}`) };
    } finally {
      running = false;
    }
  };
}

async function run(d: CommandDeps, name: Exclude<CommandName, "status" | ChatCommandName>, arg: unknown): Promise<CommandResult> {
  const before = await d.status();
  switch (name) {
    case "open":
    case "start": {
      // Opening a running KesherAI starts it again on purpose: it is a single-instance app, so this brings its window up.
      d.watchdog.userStarted();
      if (before.app.running && name === "start") return { ok: true, say: say("KesherAI is already running.", "KesherAI כבר רץ.") };
      await d.startApp(false);
      return { ok: true, say: say("Opening KesherAI.", "פותח את KesherAI.") };
    }
    case "stop": {
      if (!before.app.running) return { ok: true, say: say("KesherAI is not running.", "KesherAI לא רץ.") };
      d.watchdog.userStopped();
      await d.stopApp();
      return { ok: true, say: say("KesherAI was closed.", "KesherAI נסגר.") };
    }
    case "restart": {
      d.watchdog.pauseFor(d.now(), HOLD_MS);
      if (before.app.running) await d.stopApp();
      d.watchdog.userStarted();
      await d.startApp(false);
      return { ok: true, say: say("Restarting KesherAI.", "מפעיל מחדש את KesherAI.") };
    }
    case "repair": {
      // One click first checks the computer itself: stale locks, the SQLite state, the runtime paths. That runs
      // before anything is started or stopped, and always reports.
      const found = await repairRoutine();
      const report = repairReportText(found);
      const add = (en: string, he: string): Say => say(`${report.en} ${en}`.trim(), `${report.he} ${he}`.trim());
      // Healthy: leave it alone. Down: start it. Running but not answering (hung): close it and start it again.
      if (before.app.running && before.app.apiAnswering) return { ok: true, say: add("KesherAI is healthy; nothing to repair.", "KesherAI תקין; אין מה לתקן.") };
      d.watchdog.pauseFor(d.now(), HOLD_MS);
      if (before.app.running) await d.stopApp();
      d.watchdog.userStarted();
      await d.startApp(false);
      return { ok: true, say: before.app.running ? add("KesherAI did not answer: restarted it.", "KesherAI לא ענה: הופעל מחדש.") : add("KesherAI was down: started it.", "KesherAI היה כבוי: הופעל.") };
    }
    case "update": {
      d.watchdog.pauseFor(d.now(), HOLD_MS);
      return d.updateApp();
    }
    case "autostart": {
      if (typeof arg !== "boolean") return { ok: false, say: say('Send true or false for "autostart".', 'שלחו true או false עבור "autostart".') };
      await d.setAutostart(arg);
      return { ok: true, say: arg ? say("The Companion will start with Windows.", "ה-Companion יופעל עם Windows.") : say("The Companion will not start with Windows.", "ה-Companion לא יופעל עם Windows.") };
    }
  }
}
