/**
 * The computer-facing part: finding, starting and closing KesherAI, asking its API, free space, "start with Windows"
 * and running the installer. Windows first (the Companion is a Windows tray program for now); on other systems the
 * process calls answer "not running" and starting uses KESHER_APP_EXE.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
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
 * The ids of KesherAI's main processes (Electron has many helper processes with the same name; those carry
 * `--type=`, and the Companion itself carries "companion" in its command line, so neither counts).
 */
export async function appPids(): Promise<number[]> {
  if (process.platform !== "win32") return [];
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
  const child = spawn(appExe(), headless ? ["--headless"] : [], { detached: true, stdio: "ignore", env });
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
  if (process.platform !== "win32") return;
  const pids = await appPids();
  for (const force of [false, true]) {
    if (!pids.length) return;
    for (const pid of pids) await exec("taskkill.exe", ["/PID", String(pid), "/T", ...(force ? ["/F"] : [])], { windowsHide: true }).catch(() => undefined);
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

/** Whether the Companion starts with Windows. */
export async function autostartOn(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    await exec("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", RUN_KEY_NAME], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** Turns "start with Windows" on or off (this user only; opt-in, off until asked). */
export async function setAutostart(on: boolean, launcher: string): Promise<void> {
  if (process.platform !== "win32") throw new Error("Start with Windows is only for Windows.");
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  if (on) await exec("reg.exe", ["add", key, "/v", RUN_KEY_NAME, "/t", "REG_SZ", "/d", `wscript.exe "${launcher}"`, "/f"], { windowsHide: true });
  else await exec("reg.exe", ["delete", key, "/v", RUN_KEY_NAME, "/f"], { windowsHide: true }).catch(() => undefined);
}

/** What the "start with Windows" entry points at, for the startup toggle's diagnostics. */
export interface StartupState {
  /** Whether the entry exists in this user's Run list (always false off Windows). */
  on: boolean;
  /** The command the entry runs (`wscript.exe "C:\…\kesher-companion.vbs"`), empty when there is none. */
  target: string;
  /** Whether the file the entry points at still exists (false after a move, an uninstall or a broken install). */
  targetExists: boolean;
}

/**
 * Reads the "start with Windows" entry as one picture for the toggle: whether it is set, what it would run and
 * whether what it names still exists, so a "start with Windows" that would silently fail can be shown.
 *
 * @returns The entry's state (off, no target off Windows and on other systems).
 */
export async function startupState(): Promise<StartupState> {
  if (process.platform !== "win32") return { on: false, target: "", targetExists: false };
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  let out = "";
  try {
    out = await exec("reg.exe", ["query", key, "/v", RUN_KEY_NAME], { windowsHide: true }).then((r) => r.stdout);
  } catch {
    return { on: false, target: "", targetExists: false }; // no entry
  }
  const line = out.split(/\r?\n/).find((l) => l.includes(RUN_KEY_NAME)) ?? "";
  const m = line.match(/REG_SZ\s+(.+)$/);
  const target = (m?.[1] ?? "").trim();
  const file = target.match(/"([^"]+)"/)?.[1] ?? target.replace(/^wscript\.exe\s+/i, "").trim();
  return { on: !!target, target, targetExists: !!file && existsSync(file) };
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
  spawn(edge, [`--app=${url}`, "--window-size=440,600"], { detached: true, stdio: "ignore" }).unref();
}

/** Opens an address in the default browser. */
export function openUrl(url: string): void {
  if (process.platform === "win32") spawn("explorer.exe", [url], { detached: true, stdio: "ignore" }).unref();
}
