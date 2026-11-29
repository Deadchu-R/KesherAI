/**
 * The processor's temperature on Windows, from LibreHardwareMonitor (open source, MPL-2.0).
 *
 * Why: Windows' own thermal-zone counters do not report a Ryzen's temperature, and reading it takes a kernel driver
 * (LibreHardwareMonitor brings and installs PawnIO for that) and administrator rights. So one small program is
 * installed from the project's official GitHub release, unpacked into KesherAI's own folder, and started with one Windows
 * permission prompt that the user answers on the computer. That elevated step copies the files listed at install (with
 * their SHA-256) into an administrators-only folder under Program Files and checks every copy before the highest-rights
 * task is pointed at it, so another program of the user cannot swap the exe (or a DLL beside it) in KesherAI's
 * user-writable folder and get silent admin rights (scan 29.11). It runs only to read the temperature; its web server
 * listens on this computer only (127.0.0.1) and KesherAI reads `/data.json` with a plain HTTP request (no PowerShell
 * per reading).
 *
 * Linux and macOS are not touched: {@link CpuTempSource.status} says `supported: false` there.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { CpuTempReader } from "./gpu-guard.js";

/** The project's GitHub repository (the only place the program is downloaded from). */
export const LHM_REPO = "LibreHardwareMonitor/LibreHardwareMonitor";
/** The release API: the newest release with its files, sizes and SHA-256 digests. */
export const LHM_RELEASE_API = `https://api.github.com/repos/${LHM_REPO}/releases/latest`;
/** Every download URL must start with this (the official release files). */
export const LHM_DOWNLOAD_PREFIX = `https://github.com/${LHM_REPO}/releases/download/`;
/** The port of its web server (this computer only); not the program's default 8085, so it never meets the user's own copy. */
export const LHM_PORT = 8712;
/** The name of the Windows scheduled task that starts it elevated without asking again. */
export const LHM_TASK = "KesherAI processor temperature";
/** Release files outside this size range are refused (the program is a few MB). */
const SIZE_MIN = 500_000;
const SIZE_MAX = 150_000_000;

/** One file of a GitHub release (the fields used). */
export interface ReleaseAsset {
  name: string;
  size: number;
  /** `sha256:<hex>` when GitHub gives it. */
  digest?: string | null;
  browser_download_url: string;
}

/** A GitHub release (the fields used). */
export interface Release {
  tag_name: string;
  assets: ReleaseAsset[];
}

/** The file chosen for download. */
export interface LhmAsset {
  tag: string;
  name: string;
  url: string;
  size: number;
  /** Lowercase hex SHA-256 from the release API, when it gives one. */
  sha256?: string;
}

/**
 * Picks the program's zip from a release: the plain build for .NET Framework (it needs nothing installed on Windows 10/11).
 * Refuses a file whose URL is not an official release URL or whose size is not plausible.
 *
 * @param release - The release API's answer.
 * @returns The file, or undefined when there is no acceptable one.
 */
export function pickLhmAsset(release: Release): LhmAsset | undefined {
  const plain = (n: string) => /^LibreHardwareMonitor(-net472)?\.zip$/i.test(n);
  const a = release.assets.find((x) => x.name === "LibreHardwareMonitor.zip") ?? release.assets.find((x) => plain(x.name));
  if (!a || !a.browser_download_url.startsWith(LHM_DOWNLOAD_PREFIX)) return undefined;
  if (!Number.isFinite(a.size) || a.size < SIZE_MIN || a.size > SIZE_MAX) return undefined;
  const hex = /^sha256:([0-9a-f]{64})$/i.exec(a.digest ?? "")?.[1]?.toLowerCase();
  return { tag: release.tag_name, name: a.name, url: a.browser_download_url, size: a.size, ...(hex ? { sha256: hex } : {}) };
}

/**
 * SHA-256 of a file, streamed.
 *
 * @param file - The path.
 * @returns Lowercase hex.
 */
export function sha256File(file: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (c) => h.update(c)).on("error", fail).on("end", () => ok(h.digest("hex")));
  });
}

/**
 * Checks a downloaded file against what the release API said: the size always, the SHA-256 when it was given.
 *
 * @param asset - The chosen file.
 * @param size - The downloaded file's size in bytes.
 * @param sha256 - Its SHA-256 (lowercase hex).
 * @throws When either differs.
 */
export function verifyDownload(asset: Pick<LhmAsset, "size" | "sha256">, size: number, sha256: string): void {
  if (size !== asset.size) throw new Error(`The downloaded file is ${size} bytes, the release says ${asset.size}.`);
  if (asset.sha256 && asset.sha256 !== sha256.toLowerCase()) throw new Error("The downloaded file does not match the release's SHA-256.");
}

const TEMP_RANGE = (c: number) => c > 5 && c < 130;

/**
 * The processor package temperature from LibreHardwareMonitor's `data.json` (a tree: computer → hardware → "Temperatures"
 * → sensors with `Type`, `Text`, `RawValue`). Prefers the package sensor (AMD "Core (Tctl/Tdie)", Intel "CPU Package"),
 * then the hottest core / CCD. Only processor hardware counts.
 *
 * @param json - The parsed JSON (anything).
 * @returns Whole °C, or undefined when no processor temperature is there.
 */
export function parseLhmCpuTemp(json: unknown): number | undefined {
  type N = { Text?: unknown; Type?: unknown; ImageURL?: unknown; HardwareId?: unknown; RawValue?: unknown; Value?: unknown; Children?: unknown };
  const sensors: Array<{ name: string; c: number }> = [];
  const value = (n: N): number | undefined => {
    if (typeof n.RawValue === "number") return n.RawValue;
    // The formatted text ("61,5 °C" in some languages).
    const m = /(-?\d+(?:[.,]\d+)?)/.exec(typeof n.Value === "string" ? n.Value : "");
    return m ? Number(m[1]!.replace(",", ".")) : undefined;
  };
  const walk = (n: unknown, inCpu: boolean, depth: number): void => {
    if (!n || typeof n !== "object" || depth > 8) return;
    const o = n as N;
    const cpu = inCpu || /^\/(amd|intel)cpu\//i.test(String(o.HardwareId ?? "")) || /cpu\.png$/i.test(String(o.ImageURL ?? ""));
    if (cpu && o.Type === "Temperature" && typeof o.Text === "string") {
      const c = value(o);
      if (c !== undefined && Number.isFinite(c) && TEMP_RANGE(c)) sensors.push({ name: o.Text, c });
    }
    if (Array.isArray(o.Children)) for (const ch of o.Children) walk(ch, cpu, depth + 1);
  };
  walk(json, false, 0);
  const first = (re: RegExp) => sensors.find((s) => re.test(s.name))?.c;
  const best = first(/tctl/i) ?? first(/package/i) ?? first(/^core max$/i);
  if (best !== undefined) return Math.round(best);
  const hottest = Math.max(...sensors.filter((s) => /ccd|core/i.test(s.name)).map((s) => s.c));
  return Number.isFinite(hottest) ? Math.round(hottest) : undefined;
}

/**
 * The program's settings file: web server on (this computer only), start hidden in the tray, no login.
 *
 * @param port - The web server's port.
 */
export function lhmConfigXml(port: number): string {
  const kv: Array<[string, string]> = [["runWebServerMenuItem", "true"], ["listenerIp", "127.0.0.1"], ["listenerPort", String(port)], ["authenticationEnabled", "false"], ["startMinMenuItem", "true"], ["minTrayMenuItem", "true"]];
  return `<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <appSettings>\n${kv.map(([k, v]) => `    <add key="${k}" value="${v}" />`).join("\n")}\n  </appSettings>\n</configuration>\n`;
}

/** The program's file name (the task starts this one, in the admin folder). */
export const LHM_EXE = "LibreHardwareMonitor.exe";

/** The elevated script's exit code when a copied file does not match the hash recorded at install. */
export const HASH_MISMATCH_EXIT = 3;

/** Most files the elevated copy takes (LibreHardwareMonitor ships a few dozen; the encoded script must fit a command line). */
const MAX_FILES = 300;

/** Files at install time: path inside the program's folder (forward slashes) → lowercase hex SHA-256. */
export type FileManifest = Record<string, string>;

/** A manifest path that is safe to use in the copy: relative, no `..`, no drive, no quotes or control characters. */
export function safeManifestPath(rel: string): boolean {
  return !!rel && rel.length <= 260 && !/[:\\"'`$]/.test(rel) && ![...rel].some((ch) => ch.charCodeAt(0) < 32) && !rel.startsWith("/") && !rel.split("/").some((p) => p === ".." || p === "." || p === "");
}

/**
 * The PowerShell that installs the program for the highest-rights task, run once elevated (later starts are
 * `schtasks /Run`): empties the admin folder, copies only the listed files from KesherAI's folder, checks each copy's
 * SHA-256 against the list recorded at install (a mismatch removes the folder and exits {@link HASH_MISMATCH_EXIT}), then
 * creates the task pointing at the admin copy and starts it.
 *
 * @param src - The unpacked program folder in KesherAI's data folder.
 * @param adminDir - The administrators-only folder (under Program Files).
 * @param files - The manifest recorded at install.
 * @throws When the manifest is empty, too long or has an unsafe path.
 */
export function elevatedSetupScript(src: string, adminDir: string, files: FileManifest): string {
  const q = (s: string) => s.replace(/'/g, "''");
  const entries = Object.entries(files);
  if (!entries.length || entries.length > MAX_FILES || !(LHM_EXE in files)) throw new Error("The reader's file list is not usable; install it again.");
  for (const [rel, hex] of entries) if (!safeManifestPath(rel) || !/^[0-9a-f]{64}$/.test(hex)) throw new Error("The reader's file list is not usable; install it again.");
  const win = (rel: string) => rel.split("/").join("\\");
  const exe = `${adminDir}\\${LHM_EXE}`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$src = '${q(src)}'`,
    `$dst = '${q(adminDir)}'`,
    `$files = @{ ${entries.map(([rel, hex]) => `'${q(win(rel))}' = '${hex}'`).join("; ")} }`,
    `if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }`,
    `New-Item -ItemType Directory -Force -Path $dst | Out-Null`,
    `foreach ($k in $files.Keys) { $to = Join-Path $dst $k; New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null; Copy-Item -LiteralPath (Join-Path $src $k) -Destination $to -Force; if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash.ToLower() -ne $files[$k]) { Remove-Item -LiteralPath $dst -Recurse -Force; exit ${HASH_MISMATCH_EXIT} } }`,
    `schtasks /Create /TN '${q(LHM_TASK)}' /TR ('"' + '${q(exe)}' + '"') /SC ONCE /ST 00:00 /RL HIGHEST /F | Out-Null`,
    `schtasks /Run /TN '${q(LHM_TASK)}' | Out-Null`,
  ].join("; ");
}

/**
 * The PowerShell that removes the task and the admin folder (elevated).
 *
 * @param adminDir - The administrators-only folder.
 */
export function elevatedRemoveScript(adminDir: string): string {
  const q = (s: string) => s.replace(/'/g, "''");
  return `schtasks /Delete /TN '${q(LHM_TASK)}' /F | Out-Null; if (Test-Path -LiteralPath '${q(adminDir)}') { Remove-Item -LiteralPath '${q(adminDir)}' -Recurse -Force }`;
}

/**
 * The default administrators-only folder: `%ProgramFiles%\KesherAI\LibreHardwareMonitor` (Program Files is writable by
 * administrators only, so a program of the user cannot change what the task starts).
 *
 * @param env - The environment (tests).
 */
export function defaultAdminDir(env: NodeJS.ProcessEnv = process.env): string {
  return `${env.ProgramFiles || "C:\\Program Files"}\\KesherAI\\LibreHardwareMonitor`;
}

/**
 * The SHA-256 of every file in a folder (at most {@link MAX_FILES}, two levels of folders below the program's).
 *
 * @param root - The program's folder.
 * @returns Path (forward slashes) → hex.
 */
export async function hashFolder(root: string): Promise<FileManifest> {
  const out: FileManifest = {};
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory() && depth < 2) await walk(full, depth + 1);
      else if (e.isFile()) {
        if (Object.keys(out).length >= MAX_FILES) throw new Error("The download has too many files.");
        out[relative(root, full).split(/[\\/]/).join("/")] = await sha256File(full);
      }
    }
  };
  await walk(root, 0);
  return out;
}

/**
 * The command that shows the Windows permission prompt and runs a script elevated (one prompt; the user answers it).
 *
 * @param script - PowerShell text.
 * @returns The program and its arguments.
 */
export function elevatedCommand(script: string): { file: string; args: string[] } {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  // -PassThru + exit: the elevated script's own exit code comes back (a failed hash check is not "approved").
  return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", `$p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'; exit $p.ExitCode`] };
}

/** How long Windows' permission prompt may stay open before we stop waiting (ms): a person may need to come to the screen. */
export const PROMPT_WAIT_MS = 180_000;

/** The exit code {@link runDefault} reports when the program was still running at the time limit (so: nobody answered). */
export const RUN_TIMED_OUT = -2;

/** Where the Windows permission prompt stands (the interface's step card follows it). */
export type PromptState = "waiting" | "approved" | "declined" | "timeout";

/**
 * Tells what the elevated run's exit code means: 0 approved; {@link RUN_TIMED_OUT} nobody answered in time; anything else the
 * person said No or Windows refused (PowerShell exits 1 when "Run as administrator" is cancelled).
 *
 * @param code - The exit code from the run.
 */
export function promptOutcome(code: number): Exclude<PromptState, "waiting"> {
  return code === 0 ? "approved" : code === RUN_TIMED_OUT ? "timeout" : "declined";
}

/** What the interface shows. */
export interface CpuTempStatus {
  /** Only Windows has this reader. */
  supported: boolean;
  installed: boolean;
  /** The program answers now. */
  running: boolean;
  /** The release it came from. */
  version?: string;
  /** The start-up task exists, so starting needs no permission prompt. */
  task: boolean;
  /** What is going on now. */
  busy?: "installing" | "starting" | "stopping" | "removing";
  /** The last problem, in words. */
  error?: string;
  /** The permission prompt's state while or after "starting"; cleared when another step begins. */
  prompt?: PromptState;
}

/** What {@link CpuTempSource} needs from outside (tests pass fakes). */
export interface CpuTempDeps {
  /** KesherAI's own folder for this program. */
  dir: string;
  platform?: NodeJS.Platform;
  fetch?: typeof fetch;
  /** Runs a program; resolves with its exit code (never rejects). */
  run?: (file: string, args: string[]) => Promise<number>;
  /** Unpacks a zip into a folder. */
  extract: (archive: string, dest: string) => Promise<void>;
  /** The administrators-only folder the task starts the program from (default {@link defaultAdminDir}). */
  adminDir?: string;
}

interface Saved {
  tag: string;
  /** The program's path inside `dir`, with forward slashes. */
  exe: string;
  /** The task exists and starts the admin copy (a task made before 0.6.531 started the user-folder copy: not counted). */
  task: boolean;
  /** Every file of the program's folder with its SHA-256, recorded at install from the checked download. */
  files?: FileManifest;
  /** The task points at the admin folder (set by the elevated setup of this version). */
  admin?: boolean;
}

const runDefault = (file: string, args: string[]) => new Promise<number>((ok) => execFile(file, args, { windowsHide: true, timeout: PROMPT_WAIT_MS }, (e) => ok(e ? ((e as { killed?: boolean }).killed ? RUN_TIMED_OUT : typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0)));

/** Installs, starts, stops and removes the reader, and reads the temperature from it. */
export class CpuTempSource {
  private busy?: CpuTempStatus["busy"];
  private error?: string;
  private saved?: Saved;
  private loaded = false;
  private up = false;
  private upAt = 0;
  private prompt?: PromptState;

  /** @param d - The folder and the outside pieces. */
  constructor(private readonly d: CpuTempDeps) {}

  private get win(): boolean {
    return (this.d.platform ?? process.platform) === "win32";
  }

  private get stateFile(): string {
    return join(this.d.dir, "state.json");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const raw = await readFile(this.stateFile, "utf8").catch(() => "");
    try {
      const s = JSON.parse(raw) as Partial<Saved>;
      const files = s.files && typeof s.files === "object" && Object.entries(s.files).every(([k, v]) => safeManifestPath(k) && typeof v === "string" && /^[0-9a-f]{64}$/.test(v)) ? s.files : undefined;
      // A task from before the admin folder started the user-folder copy: it is made again (one prompt) on the next start.
      if (typeof s.tag === "string" && typeof s.exe === "string" && !s.exe.includes("..")) this.saved = { tag: s.tag, exe: s.exe, task: s.task === true && s.admin === true, ...(files ? { files } : {}), ...(s.admin === true ? { admin: true } : {}) };
    } catch {
      this.saved = undefined;
    }
  }

  private async save(): Promise<void> {
    if (this.saved) await writeFile(this.stateFile, JSON.stringify(this.saved), "utf8");
    else await rm(this.stateFile, { force: true });
  }

  private exePath(): string | undefined {
    return this.saved ? join(this.d.dir, ...this.saved.exe.split("/")) : undefined;
  }

  private get adminDir(): string {
    return this.d.adminDir ?? defaultAdminDir();
  }

  /**
   * One reading from the program's web server.
   *
   * @returns Whole °C, or undefined when it does not answer or has no processor temperature.
   */
  async read(): Promise<number | undefined> {
    try {
      const res = await (this.d.fetch ?? fetch)(`http://127.0.0.1:${LHM_PORT}/data.json`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) throw new Error(String(res.status));
      const c = parseLhmCpuTemp(await res.json());
      this.up = true;
      this.upAt = Date.now();
      return c;
    } catch {
      this.up = false;
      this.upAt = Date.now();
      return undefined;
    }
  }

  /** @returns Whether the program is installed (the guard asks this before it reads). */
  isInstalled(): boolean {
    return this.win && !!this.saved && existsSync(this.exePath()!);
  }

  /** @returns What the interface shows. */
  async status(): Promise<CpuTempStatus> {
    if (!this.win) return { supported: false, installed: false, running: false, task: false };
    await this.load();
    const installed = this.isInstalled();
    // A fresh answer at most every 3 s, however often the page asks.
    if (installed && Date.now() - this.upAt > 3000) await this.read();
    return { supported: true, installed, running: installed && this.up, ...(this.saved ? { version: this.saved.tag } : {}), task: !!this.saved?.task, ...(this.busy ? { busy: this.busy } : {}), ...(this.error ? { error: this.error } : {}), ...(this.prompt ? { prompt: this.prompt } : {}) };
  }

  /** Runs one step with the busy mark; a failure becomes the status' error. */
  private async step(name: NonNullable<CpuTempStatus["busy"]>, fn: () => Promise<void>): Promise<CpuTempStatus> {
    if (!this.win) throw new Error("The processor temperature reader is for Windows only.");
    if (this.busy) throw new Error("Something else is in progress; wait a moment.");
    await this.load();
    this.busy = name;
    this.error = undefined;
    this.prompt = undefined;
    try {
      await fn();
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = undefined;
    }
    return this.status();
  }

  /**
   * Downloads the newest official release, checks it, unpacks it into KesherAI's folder and writes its settings.
   * Then {@link start} (one permission prompt).
   *
   * @returns The status afterwards (its `error` says what failed).
   */
  install(): Promise<CpuTempStatus> {
    return this.step("installing", () => this.download());
  }

  /** The download, check and unpack of {@link install}; records every file's SHA-256 for the elevated copy. */
  private async download(): Promise<void> {
    const f = this.d.fetch ?? fetch;
    const rel = await f(LHM_RELEASE_API, { headers: { accept: "application/vnd.github+json", "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) });
    if (!rel.ok) throw new Error(`GitHub answered ${rel.status}.`);
    const asset = pickLhmAsset((await rel.json()) as Release);
    if (!asset) throw new Error("No acceptable LibreHardwareMonitor download was found in the latest release.");
    await mkdir(this.d.dir, { recursive: true });
    const zip = join(this.d.dir, "download.zip");
    const res = await f(asset.url, { headers: { "user-agent": "KesherAI" }, signal: AbortSignal.timeout(300_000) });
    if (!res.ok || !res.url.startsWith("https://")) throw new Error(`The download failed (${res.status}).`);
    const bytes = Buffer.from(await res.arrayBuffer());
    await writeFile(zip, bytes);
    try {
      verifyDownload(asset, bytes.length, createHash("sha256").update(bytes).digest("hex"));
      const into = join(this.d.dir, "app");
      await rm(into, { recursive: true, force: true });
      await this.d.extract(zip, into);
      const exe = await findExe(into);
      if (!exe) throw new Error("LibreHardwareMonitor.exe is not in the download.");
      await writeFile(join(exe, "..", "LibreHardwareMonitor.config"), lhmConfigXml(LHM_PORT), "utf8");
      const files = await hashFolder(join(exe, ".."));
      this.saved = { tag: asset.tag, exe: relative(this.d.dir, exe).split(/[\\/]/).join("/"), task: false, files };
      await this.save();
    } finally {
      await rm(zip, { force: true });
    }
  }

  /**
   * Starts the program. With its start-up task: no prompt. Without: one Windows permission prompt (run elevated: it
   * creates the task, so later starts need none). The user answers it on the computer.
   *
   * @returns The status afterwards.
   */
  start(): Promise<CpuTempStatus> {
    return this.step("starting", async () => {
      const exe = this.exePath();
      if (!this.saved || !exe || !existsSync(exe)) throw new Error("Install the processor temperature reader first.");
      const run = this.d.run ?? runDefault;
      if (this.saved.task && (await run("schtasks.exe", ["/Run", "/TN", LHM_TASK])) === 0) return;
      // An install from before the file list: download and check it again (nothing unchecked is ever elevated).
      if (!this.saved.files) await this.download();
      const files = this.saved!.files!;
      const folder = join(this.exePath()!, "..");
      // Checked here first (a changed file fails before any prompt), and again on each copy inside the elevated step.
      const now = await hashFolder(folder).catch(() => ({}) as FileManifest);
      if (Object.entries(files).some(([rel, hex]) => now[rel] !== hex)) throw new Error("The reader's files changed since they were installed. Remove it and install it again.");
      const cmd = elevatedCommand(elevatedSetupScript(folder, this.adminDir, files));
      // The prompt stays open until someone answers it: wait (up to PROMPT_WAIT_MS), and tell "no answer" from "No".
      this.prompt = "waiting";
      const code = await run(cmd.file, cmd.args);
      if (code === HASH_MISMATCH_EXIT) {
        this.prompt = "approved";
        throw new Error("A file changed while it was copied to the protected folder, so it was not started. Remove the reader and install it again.");
      }
      this.prompt = promptOutcome(code);
      if (this.prompt === "timeout") throw new Error("Nobody answered Windows' permission prompt in time. Try again and click Yes when it appears.");
      if (this.prompt === "declined") throw new Error("The permission prompt was declined or failed. Try again and click Yes.");
      this.saved!.task = true;
      this.saved!.admin = true;
      await this.save();
      // It needs a moment to open its web server.
      for (let i = 0; i < 10 && (await this.read()) === undefined; i++) await new Promise((r) => setTimeout(r, 1000));
    });
  }

  /** Stops the program (through its task; no prompt). @returns The status afterwards. */
  stop(): Promise<CpuTempStatus> {
    return this.step("stopping", async () => {
      if ((await (this.d.run ?? runDefault)("schtasks.exe", ["/End", "/TN", LHM_TASK])) !== 0 && this.up) throw new Error("It could not be stopped; close it from the tray icon.");
      this.up = false;
    });
  }

  /**
   * Stops it, removes its task and its folder.
   *
   * @returns The status afterwards.
   */
  uninstall(): Promise<CpuTempStatus> {
    return this.step("removing", async () => {
      const run = this.d.run ?? runDefault;
      await run("schtasks.exe", ["/End", "/TN", LHM_TASK]);
      const taskGone = !this.saved?.task || (await run("schtasks.exe", ["/Delete", "/TN", LHM_TASK, "/F"])) === 0;
      if (!taskGone || existsSync(this.adminDir)) {
        // A highest-rights task and the Program Files copy may need the prompt again (one prompt for both).
        const cmd = elevatedCommand(elevatedRemoveScript(this.adminDir));
        if ((await run(cmd.file, cmd.args)) !== 0) throw new Error("The start-up task or its protected folder could not be removed (the permission prompt was declined).");
      }
      await rm(join(this.d.dir, "app"), { recursive: true, force: true });
      this.saved = undefined;
      this.up = false;
      await this.save();
    });
  }
}

/** The program's file inside an unpacked folder (at most two levels down). */
async function findExe(dir: string, depth = 0): Promise<string | undefined> {
  const list = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const hit = list.find((e) => e.isFile() && e.name.toLowerCase() === "librehardwaremonitor.exe");
  if (hit) return join(dir, hit.name);
  if (depth >= 2) return undefined;
  for (const e of list) if (e.isDirectory()) {
    const f = await findExe(join(dir, e.name), depth + 1);
    if (f) return f;
  }
  return undefined;
}

/**
 * The guard's processor-temperature reader: LibreHardwareMonitor when it is installed; the older reader (Windows' thermal
 * zones, Linux's /sys) as the fallback, asked at most every 10 minutes when it never answered (on a Ryzen it never does,
 * and it costs a PowerShell start).
 *
 * @param source - The installed reader.
 * @param fallback - The older reader.
 * @param now - The clock (tests).
 */
export function chainedCpuTemp(source: Pick<CpuTempSource, "isInstalled" | "read">, fallback: CpuTempReader, now: () => number = Date.now): CpuTempReader {
  let fallbackAt = -Infinity;
  let fallbackWorked = false;
  let cheap = false;
  const f: CpuTempReader = async () => {
    if (source.isInstalled()) {
      const c = await source.read();
      cheap = c !== undefined;
      if (c !== undefined) return c;
    } else cheap = false;
    if (!fallbackWorked && now() - fallbackAt < 600_000) return undefined;
    fallbackAt = now();
    const c = await fallback();
    fallbackWorked = c !== undefined;
    return c;
  };
  Object.defineProperty(f, "cheap", { get: () => cheap });
  return f;
}
