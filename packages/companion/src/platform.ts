/**
 * The computer-facing part: finding, starting and closing KesherAI, asking its API, free space, "start with Windows"
 * (a launch agent on macOS, an autostart entry on Linux) and running the installer. Windows first (the Companion is a Windows tray program for now); on other systems the
 * process calls answer "not running" and starting uses KESHER_APP_EXE.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** KesherAI's default port (branding.config.ts defaultPort); config.json overrides it. */
export const DEFAULT_APP_PORT = 7420;
/** The name of the autostart entry in Windows' Run list. */
export const RUN_KEY_NAME = "KesherCompanion";

/** KesherAI's data folder (`~/.kesher`, or KESHER_DATA_DIR), where `companion.json` lives. */
export function dataRoot(): string {
  return process.env.KESHER_DATA_DIR ?? join(homedir(), ".kesher");
}

/** The port KesherAI listens on (from its config.json, else the default). */
export async function appPort(root = dataRoot()): Promise<number> {
  try {
    const port = (JSON.parse(await readFile(join(root, "config.json"), "utf8")) as { port?: unknown }).port;
    return typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_APP_PORT;
  } catch {
    return DEFAULT_APP_PORT;
  }
}

/** What KesherAI's `/api/health` said. */
export interface AppHealth {
  version?: string;
  busy?: string;
}

/** Asks KesherAI's API (loopback calls need no key). Undefined when it does not answer within 2 s. */
export async function askApp(port: number, fetchFn: typeof fetch = fetch): Promise<AppHealth | undefined> {
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return undefined;
    const j = (await res.json()) as { ok?: boolean; version?: unknown; busy?: unknown };
    if (!j.ok) return undefined;
    return { ...(typeof j.version === "string" ? { version: j.version } : {}), ...(typeof j.busy === "string" ? { busy: j.busy } : {}) };
  } catch {
    return undefined;
  }
}

/** The program that is KesherAI: KESHER_APP_EXE, else the one this Companion runs on (it is KesherAI's own exe, run as Node). */
export function appExe(): string {
  return process.env.KESHER_APP_EXE ?? process.execPath;
}

/** Parses the process ids a PowerShell query printed, one per line. */
export function parsePids(out: string): number[] {
  return out.split(/\r?\n/).map((l) => Number.parseInt(l.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * Picks KesherAI's main processes from `ps -A -o pid=,args=` (macOS and Linux): the line's program is the app's own
 * executable (the whole path, so another Electron app never counts), not an Electron helper (`--type=`), not the
 * Companion (its command line holds "companion") and not this process.
 *
 * @param out - What `ps` printed.
 * @param exe - The app's executable path.
 * @param self - This process's id.
 * @returns The process ids.
 */
export function pickAppPids(out: string, exe: string, self: number): number[] {
  const pids: number[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number.parseInt(m[1]!, 10);
    const args = m[2]!;
    if (pid === self || !(args === exe || args.startsWith(`${exe} `))) continue;
    if (/(?:^|\s)--type=/.test(args) || /companion/i.test(args.slice(exe.length))) continue;
    pids.push(pid);
  }
  return pids;
}

/**
 * The ids of KesherAI's main processes (Electron has many helper processes with the same name; those carry
 * `--type=`, and the Companion itself carries "companion" in its command line, so neither counts).
 */
export async function appPids(): Promise<number[]> {
  if (process.platform !== "win32") {
    try {
      const { stdout } = await exec("ps", ["-A", "-o", "pid=,args="], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
      return pickAppPids(stdout, appExe(), process.pid);
    } catch {
      return [];
    }
  }
  const name = basename(appExe());
  const script = `Get-CimInstance Win32_Process -Filter "Name='${name.replace(/'/g, "")}'" | Where-Object { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch 'companion' -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { $_.ProcessId }`;
  try {
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 15_000 });
    return parsePids(stdout);
  } catch {
    return [];
  }
}

/** Starts KesherAI detached (`headless`: no window). The Node-mode switch is removed, or the app would start as Node. */
export async function startApp(headless: boolean): Promise<void> {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(appExe(), headless ? ["--headless"] : [], { detached: true, stdio: "ignore", env, windowsHide: false });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
}

/**
 * Closes KesherAI: politely first (only its main processes, with their children), by force when it is still there
 * after `graceMs`.
 *
 * @param isUp - Whether KesherAI's main process still runs.
 * @param graceMs - How long to wait for the polite close.
 */
export async function stopApp(isUp: () => Promise<boolean>, graceMs = 8000): Promise<void> {
  const pids = await appPids();
  for (const force of [false, true]) {
    if (!pids.length) return;
    for (const pid of pids) {
      if (process.platform === "win32") await exec("taskkill.exe", ["/PID", String(pid), "/T", ...(force ? ["/F"] : [])], { windowsHide: true }).catch(() => undefined);
      // macOS and Linux: SIGTERM lets Electron close its own helpers; SIGKILL only when it is still there after the wait.
      else {
        try {
          process.kill(pid, force ? "SIGKILL" : "SIGTERM");
        } catch {
          // Already gone.
        }
      }
    }
    const until = Date.now() + (force ? 4000 : graceMs);
    while (Date.now() < until) {
      if (!(await isUp())) return;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** Free bytes on the drive of a folder. */
export async function freeBytes(folder: string): Promise<number> {
  const s = await statfs(folder);
  return s.bavail * s.bsize;
}

/** Runs a PowerShell script without any quoting trouble (as -EncodedCommand). */
async function powershell(script: string): Promise<string> {
  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 30_000 });
  return stdout;
}

/**
 * Runs the installer silently, then starts the Companion again. It is started through Windows' own process creation
 * (WMI), so it has no parent: the installer closes every KesherAI.exe, and that includes this Companion and anything
 * it started itself.
 *
 * @param file - The downloaded installer.
 * @param launcher - The Companion's launcher script (kesher-companion.vbs).
 */
export async function runInstaller(file: string, launcher: string): Promise<void> {
  const line = `cmd.exe /d /c ""${file}" /S --force-run & wscript.exe "${launcher}""`;
  await powershell(`Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${line.replace(/'/g, "''")}' } | Out-Null`);
}

/**
 * Starts the Companion again a few seconds from now, with no parent (WMI, like {@link runInstaller}), so the caller can
 * close its own port first: a second Companion on the same port would think one already runs and quit.
 *
 * @param launcher - The Companion's launcher script (kesher-companion.vbs).
 * @param delaySeconds - How long to wait before the launcher runs.
 * @returns Whether a new start was scheduled (false off Windows).
 */
export async function relaunchSelf(launcher: string, delaySeconds = 4): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const line = `cmd.exe /d /c "ping -n ${Math.max(1, Math.round(delaySeconds)) + 1} 127.0.0.1 >nul & wscript.exe "${launcher}""`;
  await powershell(`Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${line.replace(/'/g, "''")}' } | Out-Null`);
  return true;
}

/** The macOS launch agent's label (and file name, plus `.plist`). */
export const LAUNCH_AGENT_LABEL = "com.kesherai.companion";
/** The Linux autostart entry's file name (freedesktop.org autostart, read by GNOME, KDE, Xfce and the rest). */
export const AUTOSTART_DESKTOP_FILE = "kesher-companion.desktop";

/** Where and what the sign-in start entry is on macOS and Linux. */
export interface AutostartEntry {
  /** The file that makes the system start the Companion when the user signs in. */
  file: string;
  /** Its whole text. */
  text: string;
}

/** Escapes text for an XML (plist) string. */
function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/**
 * Quotes one argument for a `.desktop` file's `Exec=` line: inside double quotes `"`, `` ` ``, `$` and `\` take a
 * backslash, `%` is doubled (a field code otherwise), and the whole line's backslashes are doubled once more because
 * the key's value is itself an escaped string (Desktop Entry Specification, "The Exec key").
 */
export function desktopExecArg(arg: string): string {
  const quoted = `"${arg.replace(/["`$\\]/g, (c) => `\\${c}`)}"`;
  return quoted.replace(/%/g, "%%").replace(/\\/g, "\\\\");
}

/**
 * The sign-in start entry for macOS (a per-user launch agent) or Linux (a freedesktop.org autostart file); undefined
 * on Windows (the Run list in the registry is used there) and on other systems. Pure, so it is tested on any computer.
 *
 * Both run the same thing as the Companion runs now: KesherAI's own program in Node mode (`ELECTRON_RUN_AS_NODE=1`)
 * with the Companion's `main.js`. Nothing runs as another user and nothing needs admin rights.
 *
 * @param o - `platform` (process.platform), `home` (the user's home folder), `xdgConfig` (XDG_CONFIG_HOME, Linux),
 *   `exe` (KesherAI's program file) and `script` (the Companion's main.js).
 */
export function autostartEntry(o: { platform: string; home: string; xdgConfig?: string; exe: string; script: string }): AutostartEntry | undefined {
  if (o.platform === "darwin") {
    const text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      `  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>`,
      "  <key>ProgramArguments</key>",
      `  <array><string>${xml(o.exe)}</string><string>${xml(o.script)}</string></array>`,
      "  <key>EnvironmentVariables</key>",
      "  <dict><key>ELECTRON_RUN_AS_NODE</key><string>1</string></dict>",
      "  <key>RunAtLoad</key><true/>",
      "  <key>ProcessType</key><string>Background</string>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    return { file: posix.join(o.home, "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`), text };
  }
  if (o.platform === "linux") {
    // A relative XDG_CONFIG_HOME is invalid by the spec and must be ignored.
    const config = o.xdgConfig && o.xdgConfig.startsWith("/") ? o.xdgConfig : posix.join(o.home, ".config");
    const text = [
      "[Desktop Entry]",
      "Type=Application",
      "Name=Kesher Companion",
      "Comment=Keeps KesherAI reachable from the phone",
      `Exec=env ELECTRON_RUN_AS_NODE=1 ${desktopExecArg(o.exe)} ${desktopExecArg(o.script)}`,
      "Terminal=false",
      "NoDisplay=true",
      "X-GNOME-Autostart-enabled=true",
      "",
    ].join("\n");
    return { file: posix.join(config, "autostart", AUTOSTART_DESKTOP_FILE), text };
  }
  return undefined;
}

/** The sign-in start entry for this computer and this running Companion (its program and main.js). */
function ownAutostartEntry(): AutostartEntry | undefined {
  const script = process.argv[1];
  if (!script) return undefined;
  return autostartEntry({ platform: process.platform, home: homedir(), xdgConfig: process.env.XDG_CONFIG_HOME, exe: process.execPath, script });
}

/** Whether the Companion starts when the user signs in (Windows: the Run list; macOS: a launch agent; Linux: autostart). */
export async function autostartOn(): Promise<boolean> {
  if (process.platform !== "win32") {
    const entry = ownAutostartEntry();
    return !!entry && existsSync(entry.file);
  }
  try {
    await exec("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", RUN_KEY_NAME], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Turns "start when I sign in" on or off (this user only; opt-in, off until asked). Windows uses the Run list and the
 * launcher; macOS and Linux write or remove the entry from {@link autostartEntry} (the launch agent runs from the next
 * sign-in, so nothing is loaded into launchd now and no second Companion starts).
 *
 * @param on - Whether it should start.
 * @param launcher - The Companion's launcher script (kesher-companion.vbs, Windows only).
 */
export async function setAutostart(on: boolean, launcher: string): Promise<void> {
  if (process.platform !== "win32") {
    const entry = ownAutostartEntry();
    if (!entry) throw new Error("Starting at sign-in is not supported on this system.");
    if (!on) return void (await rm(entry.file, { force: true }));
    await mkdir(dirname(entry.file), { recursive: true });
    return void (await writeFile(entry.file, entry.text, { mode: 0o644 }));
  }
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  if (on) await exec("reg.exe", ["add", key, "/v", RUN_KEY_NAME, "/t", "REG_SZ", "/d", `wscript.exe "${launcher}"`, "/f"], { windowsHide: true });
  else await exec("reg.exe", ["delete", key, "/v", RUN_KEY_NAME, "/f"], { windowsHide: true }).catch(() => undefined);
}

/**
 * Opens a local page as a small window of its own (the quick chat): Edge's app mode, which every Windows 10 and 11
 * has, so no browser tabs or address bar; the default browser when Edge is not found.
 *
 * @param url - The address (the Companion's own page on 127.0.0.1).
 */
export function openAppWindow(url: string): void {
  if (process.platform !== "win32") return;
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]
    .filter((d): d is string => !!d)
    .map((d) => join(d, "Microsoft", "Edge", "Application", "msedge.exe"))
    .find((p) => existsSync(p));
  if (!edge) return openUrl(url);
  spawn(edge, [`--app=${url}`, "--window-size=440,600"], { detached: true, stdio: "ignore", windowsHide: false }).unref();
}

/** Opens an address in the default browser. */
export function openUrl(url: string): void {
  if (process.platform === "win32") spawn("explorer.exe", [url], { detached: true, stdio: "ignore", windowsHide: false }).unref();
}
