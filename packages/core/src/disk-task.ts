/**
 * Fast disk scans without a Windows prompt each time (Windows only), after the person allowed it once on the PC.
 *
 * That one prompt copies the scanner into `Program Files\KesherAI\disk-scan` (only administrators can write there),
 * checks the copy's SHA-256 against the one this build recorded, and creates a scheduled task that runs that copy with
 * one fixed argument. The scanner writes only into the `out` folder next to it, which only administrators can write
 * and only the person can read. So a scan asked from the phone or by an agent just starts the task: nothing a user's
 * program can write is on the path of what runs, or of what it writes.
 *
 * The task reads file names and sizes of the fixed drives, never file contents. Any program running as the person can
 * start it. Removing the permission needs one prompt on the PC too.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { win32 } from "node:path";
import type { DiskIndex } from "./disk-index.js";
import { DISK_SCAN_EXE, driveLetterOf, isDiskIndex } from "./disk-mft.js";
import { DISK_SCAN_SHA256 } from "./disk-scan-hash.js";

/** The scheduled task's name. */
export const SCAN_TASK = "KesherAI Disk Scan";

/** The elevated script's exit codes besides 0 (done) and 1 (failed). */
export const EXIT_NOT_ADMIN = 3;
export const EXIT_HASH_MISMATCH = 4;
export const EXIT_LINK = 5;

/** Runs a program; resolves with its exit code and output (never rejects). */
export type RunProgram = (file: string, args: string[], env?: Record<string, string>) => Promise<{ code: number; out: string }>;

const runDefault: RunProgram = (file, args, env) =>
  new Promise((ok) => {
    execFile(file, args, { windowsHide: true, timeout: 180_000, ...(env ? { env: { ...process.env, ...env } } : {}) }, (err, stdout) => {
      const code = (err as { code?: unknown } | null)?.code;
      ok({ code: err ? (typeof code === "number" ? code : 1) : 0, out: String(stdout) });
    });
  });

/**
 * The installed scanner's folder, its program and its results folder.
 *
 * @param env - The environment (tests). Only used to read; the elevated script asks Windows itself.
 */
export function scanTaskPaths(env: NodeJS.ProcessEnv = process.env) {
  const dir = win32.join(env.ProgramW6432 || env.ProgramFiles || "C:\\Program Files", "KesherAI", "disk-scan");
  return { dir, exe: win32.join(dir, DISK_SCAN_EXE), out: win32.join(dir, "out") };
}

/** The top of both elevated scripts: stop on any error, and load nothing from folders the user can write. */
const SCRIPT_HEAD = [
  "$ErrorActionPreference = 'Stop'",
  '$env:PSModulePath = "$PSHOME\\Modules"',
  "$base = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'KesherAI')",
  "$dir = [IO.Path]::Combine($base, 'disk-scan')",
  "$out = [IO.Path]::Combine($dir, 'out')",
  `$exe = [IO.Path]::Combine($dir, '${DISK_SCAN_EXE}')`,
  "foreach ($d in $base, $dir, $out) { if ([IO.Directory]::Exists($d) -and ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint)) { exit 5 } }",
  "$svc = New-Object -ComObject Schedule.Service",
  "$svc.Connect()",
  "$root = $svc.GetFolder('\\')",
];

/**
 * The elevated PowerShell that installs the scanner and creates the task. `__SID__` is replaced by the person's
 * account id before it starts.
 *
 * @param source - The scanner inside the app (any user program may change it: only its checked copy is used).
 * @param sha256 - What the copy must hash to.
 */
export function installScript(source: string, sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("This build has no checksum for the scanner.");
  const src = Buffer.from(source, "utf16le").toString("base64");
  return [
    ...SCRIPT_HEAD,
    "$owner = '__SID__'",
    // Another account's administrator password would make a task this person cannot start.
    "if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $owner) { exit 3 }",
    `$src = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${src}'))`,
    "foreach ($d in $base, $dir, $out) { [void][IO.Directory]::CreateDirectory($d) }",
    "function Protect($path, $readers) { $acl = New-Object Security.AccessControl.DirectorySecurity; $acl.SetSecurityDescriptorSddlForm(\"O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;$readers)\"); [IO.Directory]::SetAccessControl($path, $acl) }",
    "Protect $dir 'BU'",
    "Protect $out $owner",
    // Read once, checked, and those same bytes written: the file's attributes and streams are not copied.
    "$new = $exe + '.new'",
    "$bytes = [IO.File]::ReadAllBytes($src)",
    "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '').ToLower()",
    `if ($hash -ne '${sha256}') { exit 4 }`,
    "[IO.File]::WriteAllBytes($new, $bytes)",
    "$fs = New-Object Security.AccessControl.FileSecurity",
    "$fs.SetSecurityDescriptorSddlForm('O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)')",
    "[IO.File]::SetAccessControl($new, $fs)",
    // A task of this name is removed, never updated: an update could keep its old owner and permissions.
    `try { $root.GetTask('${SCAN_TASK}').Stop(0) } catch { }`,
    `try { $root.DeleteTask('${SCAN_TASK}', 0) } catch { }`,
    "if ([IO.File]::Exists($exe)) { Start-Sleep -Seconds 1; [IO.File]::Delete($exe) }",
    "[IO.File]::Move($new, $exe)",
    "$task = $svc.NewTask(0)",
    "$task.Principal.UserId = $owner",
    "$task.Principal.LogonType = 3",
    "$task.Principal.RunLevel = 1",
    "$task.Settings.AllowDemandStart = $true",
    "$task.Settings.MultipleInstances = 2",
    "$task.Settings.ExecutionTimeLimit = 'PT15M'",
    "$task.Settings.DisallowStartIfOnBatteries = $false",
    "$task.Settings.StopIfGoingOnBatteries = $false",
    "$action = $task.Actions.Create(0)",
    "$action.Path = $exe",
    "$action.Arguments = 'task'",
    "$action.WorkingDirectory = $dir",
    // The person may read and start the task, never change it.
    `[void]$root.RegisterTaskDefinition('${SCAN_TASK}', $task, 2, $null, $null, 3, "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;$owner)")`,
  ].join("\n");
}

/** The elevated PowerShell that removes the task and the scanner's folder with its results. */
export function removeScript(): string {
  return [
    ...SCRIPT_HEAD,
    `try { $root.GetTask('${SCAN_TASK}').Stop(0) } catch { }`,
    // Fails when there is no task, which is fine; a task that stays is a failure.
    `try { $root.DeleteTask('${SCAN_TASK}', 0) } catch { $left = $true; try { [void]$root.GetTask('${SCAN_TASK}') } catch { $left = $false }; if ($left) { exit 1 } }`,
    "if ([IO.Directory]::Exists($dir)) { Start-Sleep -Seconds 1; [IO.Directory]::Delete($dir, $true) }",
  ].join("\n");
}

/**
 * Why a `--out` file may not be written by the elevated scanner, or undefined when it is fine: it must be one
 * `<letter>.json` file, straight inside an absolute folder that is neither the scanner's own source folder nor the
 * pinned folder, with no `..`. (Links are checked again inside the elevated step.)
 *
 * @param out - The `--out` value.
 * @param source - The scanner inside the app.
 * @param env - The environment (tests).
 */
export function unsafeOutReason(out: string, source: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!win32.isAbsolute(out) || out.split(/[\\/]/).includes("..")) return "the output path is not a plain absolute path";
  if (!/^[a-z]\.json$/i.test(win32.basename(out))) return "the output file has an unexpected name";
  const folder = win32.dirname(win32.resolve(out)).toLowerCase();
  const inside = (root: string) => {
    const r = win32.resolve(root).toLowerCase();
    return folder === r || folder.startsWith(r.endsWith("\\") ? r : `${r}\\`);
  };
  if (inside(win32.dirname(source)) || inside(scanTaskPaths(env).dir)) return "the output folder is where the scanner lives";
  return undefined;
}

/**
 * The elevated PowerShell that pins the scanner and starts it once: the same checked copy as {@link installScript}
 * (read once, SHA-256 compared, those bytes written under Program Files), then only that copy runs. It does not wait
 * for the scanner (it may watch the change journal for a long time).
 *
 * @param source - The scanner inside the app (any user program may change it).
 * @param sha256 - What the copy must hash to (the build's record).
 * @param args - The scanner's arguments; `--out` is checked by {@link unsafeOutReason}.
 */
export function pinnedStartScript(source: string, sha256: string, args: string[]): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("This build has no checksum for the scanner.");
  const b64 = (t: string) => Buffer.from(t, "utf16le").toString("base64");
  const list = args.map((a) => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(a)}'))`).join(", ");
  const at = args.indexOf("--out");
  const out = at >= 0 ? args[at + 1] : undefined;
  return [
    "$ErrorActionPreference = 'Stop'",
    '$env:PSModulePath = "$PSHOME\\Modules"',
    "$base = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'KesherAI')",
    "$dir = [IO.Path]::Combine($base, 'disk-scan')",
    `$exe = [IO.Path]::Combine($dir, '${DISK_SCAN_EXE}')`,
    "foreach ($d in $base, $dir) { if ([IO.Directory]::Exists($d) -and ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint)) { exit 5 } }",
    // The output folder and file must not be links either: the scanner writes there with the highest rights.
    ...(out ? [`$out = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(out)}'))`, "foreach ($p in [IO.Path]::GetDirectoryName($out), $out) { if (([IO.Directory]::Exists($p) -or [IO.File]::Exists($p)) -and ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint)) { exit 5 } }"] : []),
    `$src = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64(source)}'))`,
    "[void][IO.Directory]::CreateDirectory($base)",
    "[void][IO.Directory]::CreateDirectory($dir)",
    "$acl = New-Object Security.AccessControl.DirectorySecurity",
    '$acl.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)")',
    "[IO.Directory]::SetAccessControl($dir, $acl)",
    "$new = $exe + '.new'",
    "$bytes = [IO.File]::ReadAllBytes($src)",
    "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '').ToLower()",
    `if ($hash -ne '${sha256}') { exit ${EXIT_HASH_MISMATCH} }`,
    "[IO.File]::WriteAllBytes($new, $bytes)",
    "$fs = New-Object Security.AccessControl.FileSecurity",
    "$fs.SetSecurityDescriptorSddlForm('O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)')",
    "[IO.File]::SetAccessControl($new, $fs)",
    "if ([IO.File]::Exists($exe)) { [IO.File]::Delete($exe) }",
    "[IO.File]::Move($new, $exe)",
    `$argList = @(${list}) | ForEach-Object { '"' + $_ + '"' }`,
    "Start-Process -FilePath $exe -ArgumentList ($argList -join ' ') -WorkingDirectory $dir -WindowStyle Hidden",
  ].join("\n");
}

/** What {@link pinnedElevate} needs from outside (tests pass fakes). */
export interface PinnedElevateDeps {
  /** The checksum the build recorded (default: this build's). */
  sha256?: string;
  env?: NodeJS.ProcessEnv;
  run?: RunProgram;
}

/**
 * An `Elevate` (disk-mft.ts) that never starts the app's own copy of the scanner: one Windows prompt runs a script that
 * checks the copy's SHA-256 against the build's record, puts it under Program Files and starts only that.
 * It rejects when there is no record, the output path is unsafe, the checksum differs or the prompt is declined.
 */
export function pinnedElevate(d: PinnedElevateDeps = {}): (exe: string, args: string[]) => Promise<void> {
  return async (exe, args) => {
    const sha = d.sha256 ?? DISK_SCAN_SHA256;
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("This build has no checksum for the scanner.");
    if (args.some((a) => a.includes('"') || a.endsWith("\\"))) throw new Error("unsafe argument");
    const at = args.indexOf("--out");
    const bad = at >= 0 ? unsafeOutReason(args[at + 1] ?? "", exe, d.env) : undefined;
    if (bad) throw new Error(bad);
    const c = elevatedScanCommand(pinnedStartScript(exe, sha, args), d.env);
    const { code } = await (d.run ?? runDefault)(c.file, c.args, c.env);
    if (code !== 0) throw new Error(code === EXIT_HASH_MISMATCH ? "The scanner does not match the build's checksum." : `The elevated start failed (${code}).`);
  };
}

/**
 * The command that shows Windows' permission prompt and runs a script elevated. The script travels in an environment
 * variable, so nothing in it is read as part of the command.
 *
 * @param script - PowerShell text.
 * @param env - The environment (tests).
 */
export function elevatedScanCommand(script: string, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; env: Record<string, string> } {
  const command = [
    // A declined prompt must end as a failure, not as exit code 0.
    "$ErrorActionPreference = 'Stop'",
    "$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$text = 'try {' + [char]10 + $env:KESHER_DS_SCRIPT.Replace('__SID__', $sid) + [char]10 + '} catch { exit 1 }'",
    "$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($text))",
    "$p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$encoded",
    "if ($null -eq $p -or $null -eq $p.ExitCode) { exit 1 }",
    "exit $p.ExitCode",
  ].join("; ");
  return { file: win32.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), args: ["-NoProfile", "-NonInteractive", "-Command", command], env: { KESHER_DS_SCRIPT: script } };
}

/**
 * Where the permission stands. `off`: it can be given; `on`: scans run without a prompt; `outdated`: on, and this
 * build ships a different scanner (giving it again updates it); `unavailable`: this build cannot give it.
 */
export type ScanPermission = "off" | "on" | "outdated" | "unavailable";

/** What {@link DiskScanTask} needs from outside (tests pass fakes). */
export interface DiskScanTaskDeps {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  /** The scanner inside the app (from `findDiskScanner`). */
  binary?: string;
  /** The checksum the build recorded. */
  sha256?: string;
  run?: RunProgram;
  exists?: (p: string) => boolean;
  read?: (p: string) => Promise<Buffer>;
  /** Longest wait for a scan's result (default 5 min). */
  maxWaitMs?: number;
  pollMs?: number;
}

/** Gives, removes and uses the permission. */
export class DiskScanTask {
  private cached?: { at: number; state: ScanPermission };

  /** @param d - The outside pieces. */
  constructor(private readonly d: DiskScanTaskDeps = {}) {}

  private get windows() {
    return (this.d.platform ?? process.platform) === "win32";
  }
  private get paths() {
    return scanTaskPaths(this.d.env);
  }
  private run(file: string, args: string[], env?: Record<string, string>) {
    return (this.d.run ?? runDefault)(file, args, env);
  }
  private schtasks(...args: string[]) {
    return this.run(win32.join(this.d.env?.SystemRoot || process.env.SystemRoot || "C:\\Windows", "System32", "schtasks.exe"), args);
  }
  private read(p: string) {
    return (this.d.read ?? readFile)(p);
  }
  private async json(p: string): Promise<unknown> {
    try {
      return JSON.parse((await this.read(p)).toString("utf8")) as unknown;
    } catch {
      return undefined;
    }
  }

  /** Whether the task exists and starts the installed scanner, and nothing else. */
  private async installed(): Promise<boolean> {
    const { exe } = this.paths;
    if (!(this.d.exists ?? existsSync)(exe)) return false;
    const q = await this.schtasks("/Query", "/TN", `\\${SCAN_TASK}`, "/XML");
    const tag = (name: string) => [...q.out.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, "g"))].map((m) => m[1]!.trim());
    return q.code === 0 && tag("Command").join("|").replace(/"/g, "").toLowerCase() === exe.toLowerCase() && tag("Arguments").join("|") === "task";
  }

  /** The permission's state (kept for 30 s); undefined outside Windows. */
  async status(): Promise<ScanPermission | undefined> {
    if (!this.windows) return undefined;
    if (this.cached && Date.now() - this.cached.at < 30_000) return this.cached.state;
    const sha = this.d.sha256 ?? DISK_SCAN_SHA256;
    let state: ScanPermission = this.d.binary && sha ? "off" : "unavailable";
    if (await this.installed()) {
      const copy = sha ? await this.read(this.paths.exe).then((b) => createHash("sha256").update(b).digest("hex"), () => sha) : sha;
      state = copy === sha || !this.d.binary ? "on" : "outdated";
    }
    this.cached = { at: Date.now(), state };
    return state;
  }

  private async elevated(script: string): Promise<number> {
    const c = elevatedScanCommand(script, this.d.env);
    const { code } = await this.run(c.file, c.args, c.env);
    this.cached = undefined;
    return code;
  }

  /**
   * Shows the one Windows prompt and installs the scanner and its task. Call only for a tap on the PC itself.
   *
   * @returns The script's exit code (0 done; a declined prompt is not 0).
   */
  async allow(): Promise<number> {
    const sha = this.d.sha256 ?? DISK_SCAN_SHA256;
    if (!this.windows || !this.d.binary || !sha) return 1;
    return this.elevated(installScript(this.d.binary, sha));
  }

  /** Shows a Windows prompt and removes the task, the scanner copy and its results. */
  async remove(): Promise<number> {
    return this.windows ? this.elevated(removeScript()) : 1;
  }

  /**
   * Starts the task and waits for the drive's new index.
   *
   * @returns The index, or undefined when another engine should scan (not a fixed NTFS drive, the task did not start,
   *   or no result in time).
   */
  async scan(root: string): Promise<DiskIndex | undefined> {
    const letter = driveLetterOf(root);
    if (!letter || !this.windows) return undefined;
    const file = win32.join(this.paths.out, `${letter.toLowerCase()}.json`);
    const doneFile = win32.join(this.paths.out, "done.json");
    type Done = { at?: number; drives?: string[] } | undefined;
    const before = (await this.json(file)) as { at?: string } | undefined;
    const doneBefore = ((await this.json(doneFile)) as Done)?.at ?? 0;
    if ((await this.schtasks("/Run", "/TN", `\\${SCAN_TASK}`)).code !== 0) return undefined;
    const deadline = Date.now() + (this.d.maxWaitMs ?? 5 * 60_000);
    while (Date.now() < deadline) {
      const done = (await this.json(doneFile)) as Done;
      const ended = (done?.at ?? 0) > doneBefore;
      const idx = await this.json(file);
      // A run already going when we asked may have written this drive before we looked: its end says so.
      if (isDiskIndex(idx) && (idx.at > (before?.at ?? "") || (ended && done?.drives?.includes(letter)))) return idx;
      if (ended) return undefined;
      await new Promise((r) => setTimeout(r, this.d.pollMs ?? 500));
    }
    return undefined;
  }
}
