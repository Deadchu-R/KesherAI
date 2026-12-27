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
import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { elevatedCommand, HASH_MISMATCH_EXIT, PROMPT_WAIT_MS, promptOutcome, RUN_TIMED_OUT, sha256File } from "./cpu-temp.js";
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

/** The file beside the helper that holds its SHA-256 (lowercase hex), written when the helper is built. */
export const hashFileOf = (exe: string): string => `${exe}.sha256`;

/** The administrators-only folder the helper runs from: `%ProgramFiles%\KesherAI\disk-scan` (writable by administrators only). */
export function diskScanAdminDir(env: NodeJS.ProcessEnv = process.env): string {
  return `${env.ProgramFiles || "C:\\Program Files"}\\KesherAI\\disk-scan`;
}

/**
 * The PowerShell run once elevated: empties the admin folder, copies the helper there, checks the copy's SHA-256 against
 * the recorded one (a mismatch removes the folder and exits {@link HASH_MISMATCH_EXIT}), then starts the copy.
 *
 * @param src - The helper in the app's (user-writable) folder.
 * @param adminDir - The administrators-only folder.
 * @param sha256 - The recorded hash (lowercase hex).
 * @param args - The helper's arguments (no double quotes, checked by the caller).
 */
export function pinnedHelperScript(src: string, adminDir: string, sha256: string, args: string[]): string {
  const q = (s: string) => s.replace(/'/g, "''");
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("The helper's recorded SHA-256 is not usable.");
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$dst = '${q(adminDir)}'`,
    `$to = Join-Path $dst '${DISK_SCAN_EXE}'`,
    `if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }`,
    `New-Item -ItemType Directory -Force -Path $dst | Out-Null`,
    `Copy-Item -LiteralPath '${q(src)}' -Destination $to -Force`,
    `if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash.ToLower() -ne '${sha256}') { Remove-Item -LiteralPath $dst -Recurse -Force; exit ${HASH_MISMATCH_EXIT} }`,
    `Start-Process -FilePath $to -ArgumentList '${q(args.map((a) => `"${a}"`).join(" "))}' -WindowStyle Hidden`,
  ].join("; ");
}

/** What {@link pinnedElevate} needs from outside (tests pass fakes). */
export interface PinnedDeps {
  /** The administrators-only folder (default {@link diskScanAdminDir}). */
  adminDir?: string;
  /** Runs a program and resolves with its exit code, never rejecting (default: a real run; never used in tests). */
  run?: (file: string, args: string[]) => Promise<number>;
  /** Reads a text file (default `readFile`). */
  readText?: (p: string) => Promise<string>;
  /** SHA-256 of a file (default {@link sha256File}). */
  hashOf?: (p: string) => Promise<string>;
}

const runElevated = (file: string, args: string[]) => new Promise<number>((ok) => execFile(file, args, { windowsHide: true, timeout: PROMPT_WAIT_MS }, (e) => ok(e ? ((e as { killed?: boolean }).killed ? RUN_TIMED_OUT : typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0)));

/**
 * An {@link Elevate} that pins the helper: before the prompt it checks the helper against the SHA-256 recorded at build
 * time (missing record or a different hash: refused); in the one elevated step it copies the helper to the
 * administrators-only folder, checks the copy again and starts it from there, so a program of the user cannot swap the exe
 * in the app's folder between the check and the prompt (same approach as cpu-temp.ts).
 *
 * @param d - The outside pieces (fakes in tests).
 */
export function pinnedElevate(d: PinnedDeps = {}): Elevate {
  return async (exe, args) => {
    if (args.some((a) => a.includes('"') || a.endsWith("\\"))) throw new Error("unsafe argument");
    const recorded = (await (d.readText ?? ((p) => readFile(p, "utf8")))(hashFileOf(exe)).catch(() => "")).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(recorded)) throw new Error("The disk scan helper has no recorded SHA-256; it is not started.");
    const actual = await (d.hashOf ?? sha256File)(exe).catch(() => "");
    if (actual !== recorded) throw new Error("The disk scan helper does not match its recorded SHA-256; it is not started.");
    const cmd = elevatedCommand(pinnedHelperScript(exe, d.adminDir ?? diskScanAdminDir(), recorded, args));
    const code = await (d.run ?? runElevated)(cmd.file, cmd.args);
    if (code === HASH_MISMATCH_EXIT) throw new Error("The disk scan helper changed while it was copied; it is not started.");
    if (promptOutcome(code) !== "approved") throw new Error("The permission prompt was declined or not answered.");
  };
}

/**
 * Starts the helper through Windows' elevation prompt, pinned by SHA-256 and run from the protected folder
 * ({@link pinnedElevate}). The helper's arguments travel inside the encoded script as quoted literals; a path with a
 * double quote or a trailing backslash is refused.
 */
export const elevateWithPowerShell: Elevate = (exe, args) => pinnedElevate()(exe, args);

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
  /** Starts it elevated (tests replace it). */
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
    await (o.elevate ?? elevateWithPowerShell)(o.binary, ["index", "--root", `${letter}:`, "--out", f.out, "--watch-minutes", String(o.watchMinutes ?? 0)]);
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
