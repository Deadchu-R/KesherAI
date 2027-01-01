/**
 * PC Health's disk manager: the fast scan engine (`engine: "mft"`) and the live "what just grew".
 *
 * On Windows, `kesher-disk-scan.exe` (tools/kesher-disk-scan, Rust) reads an NTFS drive's master file table
 * directly: seconds for a whole drive instead of minutes for the folder walker in disk-index.ts. Reading a raw volume
 * needs an elevated process, so the person approves one Windows prompt per scan, and only a scan asked for on the PC
 * itself uses it (a scan started from the phone would leave a prompt nobody can answer).
 *
 * The helper writes the same {@link DiskIndex} JSON the walker builds, then may stay for a while reading the drive's
 * change journal: it rewrites the index as files grow or vanish (no new scan) and lists what grew most.
 *
 * Everything falls back to the walker: no helper (macOS, Linux, a build without it), not NTFS, the prompt declined
 * or not answered, any error. The helper only reads the drive; its only writes are its own files in `dir`.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { DISK_SCAN_SHA256 } from "./disk-scan-hash.js";
import { buildIndex, type DiskIndex, type IndexNode, type IndexProgress } from "./disk-index.js";

/** The helper's file name. */
export const DISK_SCAN_EXE = "kesher-disk-scan.exe";

/**
 * Where the helper is: packed with the app (`resources/disk-scan/`) or built in the repository. Windows only.
 *
 * @param platform - The OS (tests pass another one).
 * @param resources - The app's resources folder (Electron's `process.resourcesPath`).
 * @param exists - File check (tests replace it).
 */
export function findDiskScanner(platform: string = process.platform, resources: string | undefined = (process as { resourcesPath?: string }).resourcesPath, exists: (p: string) => boolean = existsSync): string | undefined {
  if (platform !== "win32") return undefined;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resources && join(resources, "disk-scan", DISK_SCAN_EXE), resolve(here, "../../../tools/kesher-disk-scan/target/release", DISK_SCAN_EXE)];
  return candidates.find((p): p is string => !!p && exists(p));
}

/** The drive letter of a drive root (`C:\` → `C`); undefined for folders, network shares and other systems. */
export function driveLetterOf(root: string): string | undefined {
  return /^([A-Za-z]):[\\/]?$/.exec(root)?.[1]?.toUpperCase();
}

/** The helper's files for one drive in `dir`. */
export function mftFiles(dir: string, letter: string) {
  const base = join(dir, letter.toLowerCase());
  return { out: `${base}.json`, error: `${base}.error.json`, growth: `${base}.growth.json`, stop: `${base}.stop` };
}

/** Whether a parsed JSON value has the shape of a {@link DiskIndex} (the helper's output is checked, not trusted). */
export function isDiskIndex(x: unknown): x is DiskIndex {
  const i = x as Partial<DiskIndex> | null;
  const node = (n: unknown): n is IndexNode => {
    const v = n as Partial<IndexNode> | null;
    return !!v && typeof v.n === "string" && typeof v.b === "number" && typeof v.c === "number";
  };
  return !!i && typeof i.at === "string" && typeof i.ms === "number" && typeof i.root === "string" && (i.engine === "mft" || i.engine === "walker") && typeof i.entries === "number" && typeof i.partial === "boolean" && node(i.tree);
}

/** Starts a program elevated. Resolves once it runs (the prompt was approved); rejects when declined. */
export type Elevate = (exe: string, args: string[]) => Promise<void>;

/**
 * Starts the helper through Windows' elevation prompt (PowerShell `Start-Process -Verb RunAs`). The program and its
 * arguments travel in environment variables, never inside the command text, so a path cannot inject a command.
 */
export const elevateWithPowerShell: Elevate = (exe, args) => {
  if (args.some((a) => a.includes('"') || a.endsWith("\\"))) return Promise.reject(new Error("unsafe argument"));
  const command = "Start-Process -FilePath $env:KESHER_DS_EXE -ArgumentList $env:KESHER_DS_ARGS -Verb RunAs -WindowStyle Hidden";
  return new Promise((ok, fail) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 120_000, env: { ...process.env, KESHER_DS_EXE: exe, KESHER_DS_ARGS: args.map((a) => `"${a}"`).join(" ") } }, (err) => (err ? fail(err) : ok()));
  });
};

/** Exit code of the pinning script when the helper's bytes do not match the recorded SHA-256. */
export const EXIT_PIN_MISMATCH = 4;

/**
 * The elevated PowerShell that pins the helper: it reads the helper once, checks those bytes against `sha256`, writes
 * them into a folder only administrators can write (`%ProgramFiles%\KesherAI\disk-run`) and starts that copy.
 * Nothing a user program can write is run with the highest rights.
 *
 * @param source - The helper inside the app (any user program may change it: only its checked bytes are used).
 * @param args - The helper's arguments.
 * @param sha256 - What the helper must hash to.
 */
export function pinnedRunScript(source: string, args: string[], sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("This build has no checksum for the scanner.");
  const text = (t: string) => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(t, "utf16le").toString("base64")}'))`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$base = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'KesherAI')",
    "$dir = [IO.Path]::Combine($base, 'disk-run')",
    `$exe = [IO.Path]::Combine($dir, '${DISK_SCAN_EXE}')`,
    "foreach ($d in $base, $dir) { if ([IO.Directory]::Exists($d) -and ([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint)) { exit 5 } }",
    `$src = ${text(source)}`,
    "$bytes = [IO.File]::ReadAllBytes($src)",
    "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '').ToLower()",
    `if ($hash -ne '${sha256}') { exit ${EXIT_PIN_MISMATCH} }`,
    "[void][IO.Directory]::CreateDirectory($dir)",
    "$acl = New-Object Security.AccessControl.DirectorySecurity",
    '$acl.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")',
    "[IO.Directory]::SetAccessControl($dir, $acl)",
    "if ([IO.File]::Exists($exe)) { [IO.File]::Delete($exe) }",
    "[IO.File]::WriteAllBytes($exe, $bytes)",
    `$a = ${text(args.map((x) => `"${x}"`).join(" "))}`,
    "Start-Process -FilePath $exe -ArgumentList $a -WindowStyle Hidden",
  ].join("\n");
}

/** What {@link elevatePinned} needs; tests replace all of it. */
export interface PinDeps {
  /** The checksum the build recorded (default: this build's). */
  sha256?: string;
  /** Reads the helper's bytes. */
  read?: (p: string) => Promise<Buffer>;
  /** Shows the prompt and runs the script elevated; rejects when declined or when the script fails. */
  runElevated?: (script: string) => Promise<void>;
}

/** Runs a PowerShell script through Windows' elevation prompt; the script travels in an environment variable. */
const runElevatedPowerShell = (script: string): Promise<void> => {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($env:KESHER_DS_SCRIPT))",
    "$p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$encoded",
    "if ($null -eq $p -or $p.ExitCode -ne 0) { exit 1 }",
  ].join("; ");
  const file = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((ok, fail) => {
    execFile(file, ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 120_000, env: { ...process.env, KESHER_DS_SCRIPT: script } }, (err) => (err ? fail(err) : ok()));
  });
};

/**
 * An {@link Elevate} that pins the helper: the exe is hashed here first (a swapped or unknown exe is refused before
 * any prompt), then the one elevated step checks the same SHA-256 again and runs a protected copy, so a swap between
 * the check and the prompt does not run either. The prompt itself is always asked.
 */
export function elevatePinned(d: PinDeps = {}): Elevate {
  return async (exe, args) => {
    if (args.some((a) => a.includes('"') || a.endsWith("\\"))) throw new Error("unsafe argument");
    const sha = d.sha256 ?? DISK_SCAN_SHA256;
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("This build has no checksum for the scanner.");
    const bytes = await (d.read ?? readFile)(exe);
    if (createHash("sha256").update(bytes).digest("hex") !== sha) throw new Error("The scanner does not match this build.");
    await (d.runElevated ?? runElevatedPowerShell)(pinnedRunScript(exe, args, sha));
  };
}

/** How to run the helper. */
export interface MftOptions {
  /** The helper (from {@link findDiskScanner}). */
  binary: string;
  /** Folder for its files (in KesherAI's data folder). */
  dir: string;
  /** Minutes to keep reading the change journal after the scan (0: none; the helper caps it at 240). */
  watchMinutes?: number;
  /** Longest wait for the index after the prompt (default 5 min). */
  maxWaitMs?: number;
  /** How often to look for the result (default 500 ms). */
  pollMs?: number;
  /** How long an earlier watch gets to end (default 7 s; tests use 0). */
  stopWaitMs?: number;
  /** Starts it elevated (default: {@link elevatePinned}; tests replace it). */
  elevate?: Elevate;
}

/**
 * Why the helper's output folder must not be used for an elevated write, or undefined when it is fine. The helper runs
 * with the highest rights, so a link (symlink or junction) that a program of the user planted at the folder or at one
 * of its files would turn the helper's write into a write anywhere. A missing file is fine (the helper creates it).
 *
 * @param dir - The helper's folder.
 * @param files - The files the helper writes there.
 * @param stat - `lstat` (tests replace it): must not follow links.
 */
export async function unsafeOutputReason(dir: string, files: string[], stat: (p: string) => Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }> = lstat): Promise<string | undefined> {
  const look = (p: string) => stat(p).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));
  try {
    const d = await look(dir);
    if (!d || d.isSymbolicLink() || !d.isDirectory()) return "folder is not a plain folder";
    for (const f of files) {
      const s = await look(f);
      if (s && (s.isSymbolicLink() || !s.isFile())) return "output is not a plain file";
    }
  } catch {
    return "output could not be checked";
  }
  return undefined;
}

/** Reads a JSON file; undefined when it is missing or not (yet) valid JSON. */
const readJson = (p: string): Promise<unknown> =>
  readFile(p, "utf8").then(
    (t) => {
      try {
        return JSON.parse(t) as unknown;
      } catch {
        return undefined;
      }
    },
    () => undefined,
  );

/**
 * Scans a drive with the helper. @returns the index, or undefined when the walker should do it instead (not a
 * drive letter, prompt declined, not NTFS, an error, or no answer in time).
 */
export async function buildIndexMft(root: string, o: MftOptions): Promise<DiskIndex | undefined> {
  const letter = driveLetterOf(root);
  if (!letter) return undefined;
  const f = mftFiles(o.dir, letter);
  await mkdir(o.dir, { recursive: true });
  // A journal watch may still run from an earlier scan: it is ended first (it looks every 5 s), then old results go.
  if (existsSync(f.out)) {
    await writeFile(f.stop, "").catch(() => undefined);
    await new Promise((r) => setTimeout(r, o.stopWaitMs ?? 7000));
  }
  await Promise.all([f.out, f.error, f.growth].map((p) => rm(p, { force: true })));
  await rm(f.stop, { force: true });
  // The helper writes with the highest rights: never through a link planted in its folder (checked again below).
  const outputs = [f.out, f.error, f.growth, f.stop];
  if (await unsafeOutputReason(o.dir, outputs)) return undefined;
  const started = Date.now();
  try {
    await (o.elevate ?? elevatePinned())(o.binary, ["index", "--root", `${letter}:`, "--out", f.out, "--watch-minutes", String(o.watchMinutes ?? 0)]);
  } catch {
    return undefined; // declined, or the prompt could not be shown
  }
  const deadline = started + (o.maxWaitMs ?? 5 * 60_000);
  while (Date.now() < deadline) {
    if (await unsafeOutputReason(o.dir, outputs)) return undefined;
    const idx = await readJson(f.out);
    if (isDiskIndex(idx)) return idx;
    if (existsSync(f.error)) return undefined;
    await new Promise((r) => setTimeout(r, o.pollMs ?? 500));
  }
  return undefined;
}

/**
 * Builds a drive's index with the fastest engine that works: the helper when `o.mft` is given and it succeeds,
 * otherwise the folder walker.
 *
 * @param root - The drive root or folder.
 * @param o - The walker's options, plus `mft` to try the helper first.
 */
export async function buildIndexFast(root: string, o: { mft?: MftOptions; maxMs?: number; maxEntries?: number; concurrency?: number; onProgress?: (p: IndexProgress) => void } = {}): Promise<DiskIndex> {
  const { mft, ...walker } = o;
  const fast = mft ? await buildIndexMft(root, mft).catch(() => undefined) : undefined;
  return fast ?? buildIndex(root, walker);
}

/**
 * The helper's latest index for a drive, when it rewrote it after `since` (the journal watch keeps it current).
 *
 * @param dir - The helper's folder.
 * @param letter - The drive letter.
 * @param since - The `at` of the index already shown.
 */
export async function readLiveIndex(dir: string, letter: string, since: string): Promise<DiskIndex | undefined> {
  const idx = await readJson(mftFiles(dir, letter).out);
  return isDiskIndex(idx) && idx.at > since ? idx : undefined;
}

/** What grew on a drive since its fast scan (from the change journal). */
export interface LiveGrowth {
  since: string;
  at: string;
  items: Array<{ path: string; grew: number; bytes: number }>;
}

/** Reads "what just grew" for a drive, when the helper is watching it (or watched it). */
export async function readGrowth(dir: string, letter: string): Promise<LiveGrowth | undefined> {
  const g = (await readJson(mftFiles(dir, letter).growth)) as Partial<LiveGrowth> | undefined;
  if (!g || typeof g.since !== "string" || typeof g.at !== "string" || !Array.isArray(g.items)) return undefined;
  const items = g.items.filter((i): i is LiveGrowth["items"][number] => !!i && typeof i.path === "string" && typeof i.grew === "number" && typeof i.bytes === "number");
  return { since: g.since, at: g.at, items };
}

/** Asks a running journal watch to end (it checks every few seconds). */
export async function stopWatch(dir: string, letter: string): Promise<void> {
  await writeFile(mftFiles(dir, letter).stop, "").catch(() => undefined);
}
