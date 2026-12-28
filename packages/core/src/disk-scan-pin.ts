/**
 * Pins the elevated disk-scan helper, the way cpu-temp.ts pins its reader.
 *
 * The packed helper lives in `resources/disk-scan`, a folder the user's own programs can write in. So before the
 * prompt its SHA-256 is compared with the hash recorded when the app was packed (`kesher-disk-scan.exe.sha256` next to
 * it, written by apps/desktop/build/hash-disk-scan.cjs). A mismatch is refused with no prompt. After the prompt, the one
 * elevated step copies the exe into an administrators-only folder under Program Files, checks the copy's hash again and
 * runs only that copy. A helper built in the repository (development) is not packed and runs as before.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute, resolve } from "node:path";

/** The recorded hash's file name, next to the helper. */
export const DISK_SCAN_HASH_FILE = "kesher-disk-scan.exe.sha256";

/** Exit code of the elevated step when the copy's hash differs. */
export const DISK_SCAN_HASH_MISMATCH_EXIT = 87;

/** Whether `file` is inside `folder` (plain path check). */
export function isInside(folder: string, file: string): boolean {
  const rel = relative(resolve(folder), resolve(file));
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
}

/** `%ProgramFiles%\KesherAI\disk-scan`: administrators-only (a program of the user cannot write in Program Files). */
export function defaultDiskScanAdminDir(env: NodeJS.ProcessEnv = process.env): string {
  return `${env.ProgramFiles || "C:\\Program Files"}\\KesherAI\\disk-scan`;
}

/** SHA-256 of a file (lowercase hex). */
export const sha256OfFile = (p: string): Promise<string> => readFile(p).then((b) => createHash("sha256").update(b).digest("hex"));

/** Reads the recorded hash; undefined when missing or malformed. */
export async function readRecordedHash(exe: string, read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")): Promise<string | undefined> {
  const text = await read(join(dirname(exe), DISK_SCAN_HASH_FILE)).catch(() => "");
  return /^\s*([0-9a-fA-F]{64})\b/.exec(text)?.[1]?.toLowerCase();
}

/** What a start will be. */
export type PinPlan = { refused: string } | { exe: string; args: string[] };

/** Injected parts (tests replace them). */
export interface PinDeps {
  /** The app's resources folder; the helper is pinned when it is inside `<resources>/disk-scan`. */
  resources?: string;
  /** The administrators-only folder. */
  adminDir?: string;
  hashOf?: (p: string) => Promise<string>;
  readHash?: (exe: string) => Promise<string | undefined>;
}

/** Quotes for a PowerShell single-quoted string. */
const q = (s: string) => s.replace(/'/g, "''");

/**
 * The PowerShell run elevated: stops on any error, copies the exe, compares the copy's hash (a mismatch removes the
 * copy and exits {@link DISK_SCAN_HASH_MISMATCH_EXIT}), refuses an output folder or file that is a link, then starts
 * the copy with the same arguments.
 *
 * @param src - The packed exe.
 * @param adminDir - The administrators-only folder.
 * @param hash - The recorded SHA-256.
 * @param args - The helper's arguments; the one after `--out` is the output file.
 */
export function pinnedScanScript(src: string, adminDir: string, hash: string, args: string[], exeName = "kesher-disk-scan.exe"): string {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("bad hash");
  const outAt = args.indexOf("--out");
  const out = outAt >= 0 ? args[outAt + 1] : undefined;
  const link = (p: string) => `if (Test-Path -LiteralPath '${q(p)}') { if ((Get-Item -LiteralPath '${q(p)}' -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 88 } }`;
  const argList = args.map((a) => `"${a}"`).join(" ");
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$dst = '${q(adminDir)}'`,
    `$exe = Join-Path $dst '${q(exeName)}'`,
    `if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }`,
    `New-Item -ItemType Directory -Force -Path $dst | Out-Null`,
    `Copy-Item -LiteralPath '${q(src)}' -Destination $exe -Force`,
    `if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower() -ne '${hash}') { Remove-Item -LiteralPath $dst -Recurse -Force; exit ${DISK_SCAN_HASH_MISMATCH_EXIT} }`,
    ...(out ? [link(dirname(out)), link(out)] : []),
    `Start-Process -FilePath $exe -ArgumentList '${q(argList)}' -WindowStyle Hidden`,
  ].join("; ");
}

/**
 * Decides how to start the helper. A packed helper must match its recorded hash now (refused before any prompt,
 * with the reason) and then starts through the pinned script; any other helper starts as given.
 *
 * @param exe - The helper found by `findDiskScanner`.
 * @param args - Its arguments.
 */
export async function planPinnedStart(exe: string, args: string[], d: PinDeps = {}): Promise<PinPlan> {
  const resources = d.resources ?? (process as { resourcesPath?: string }).resourcesPath;
  if (!resources || !isInside(join(resources, "disk-scan"), exe)) return { exe, args };
  const recorded = await (d.readHash ?? readRecordedHash)(exe);
  if (!recorded) return { refused: "The disk scanner has no recorded hash, so it was not started." };
  const actual = await (d.hashOf ?? sha256OfFile)(exe).catch(() => undefined);
  if (actual !== recorded) return { refused: "The disk scanner does not match the hash recorded when KesherAI was installed, so it was not started." };
  const script = pinnedScanScript(exe, d.adminDir ?? defaultDiskScanAdminDir(), recorded, args);
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return { exe: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded] };
}
