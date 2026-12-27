/**
 * Pins `kesher-disk-scan.exe` before the elevated start (same idea as cpu-temp.ts): the exe sits in a folder the user's
 * own programs can write in (`resources/disk-scan`), so a program running as the user could swap it before the prompt.
 * In the one elevated step the exe is copied to an administrators-only folder under Program Files, its SHA-256 is
 * checked there against the hash the build wrote next to the exe (`kesher-disk-scan.exe.sha256`), and only the
 * protected copy is started. A missing or different hash means it does not start.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

/** The elevated script's exit code when the copied exe does not match the pinned hash. */
export const PIN_MISMATCH_EXIT = 3;

/** The file the build writes next to the exe: `<exe>.sha256`, first token = lowercase hex SHA-256. */
export const hashFileOf = (exe: string): string => `${exe}.sha256`;

/** Reads the pinned hash next to the exe; undefined when the file is missing or has no valid hash. */
export async function readPinnedHash(exe: string): Promise<string | undefined> {
  const text = await readFile(hashFileOf(exe), "utf8").catch(() => "");
  const m = /^\s*([0-9a-f]{64})(?:\s|$)/i.exec(text);
  return m?.[1]?.toLowerCase();
}

/** The administrators-only folder for the protected copy: `%ProgramFiles%\KesherAI\disk-scan`. */
export function defaultScanAdminDir(env: NodeJS.ProcessEnv = process.env): string {
  return `${env.ProgramFiles || "C:\\Program Files"}\\KesherAI\\disk-scan`;
}

/** SHA-256 of a file (lowercase hex). */
export function sha256OfFile(file: string): Promise<string> {
  return readFile(file).then((b) => createHash("sha256").update(b).digest("hex"));
}

/**
 * The PowerShell run elevated: copies the exe to the admin folder, checks the copy's SHA-256 (a mismatch removes it and
 * exits {@link PIN_MISMATCH_EXIT}), then starts the protected copy hidden.
 *
 * @param src - The exe next to the app.
 * @param adminDir - The administrators-only folder.
 * @param sha256 - The pinned hash (lowercase hex).
 * @param args - The helper's arguments (no quotes, no trailing backslash).
 * @throws When the hash or an argument is unusable.
 */
export function pinnedStartScript(src: string, adminDir: string, sha256: string, args: string[]): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("unusable hash");
  if (args.some((a) => a.includes('"') || a.endsWith("\\"))) throw new Error("unsafe argument");
  const q = (s: string) => s.replace(/'/g, "''");
  const exeName = basename(src.replace(/\\/g, "/"));
  const argList = args.map((a) => `"${a}"`).join(" ");
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$dst = '${q(adminDir)}'`,
    `$to = Join-Path $dst '${q(exeName)}'`,
    `New-Item -ItemType Directory -Force -Path $dst | Out-Null`,
    `if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Force }`,
    `Copy-Item -LiteralPath '${q(src)}' -Destination $to -Force`,
    `if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash.ToLower() -ne '${sha256}') { Remove-Item -LiteralPath $to -Force; exit ${PIN_MISMATCH_EXIT} }`,
    `Start-Process -FilePath $to -ArgumentList '${q(argList)}' -WindowStyle Hidden`,
  ].join("; ");
}

/** Runs a PowerShell script elevated and resolves with its exit code (rejects when the prompt was declined). */
export type RunElevatedScript = (script: string) => Promise<number>;

/** The real runner: one UAC prompt (`Start-Process -Verb RunAs -Wait`); the script travels encoded in an environment variable. */
export const runElevatedScriptWithPowerShell: RunElevatedScript = (script) => {
  const command = "$p = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$env:KESHER_DS_ENC -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode";
  const enc = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((ok, fail) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 120_000, env: { ...process.env, KESHER_DS_ENC: enc } }, (err) => {
      if (!err) return ok(0);
      const code = (err as { code?: unknown }).code;
      return typeof code === "number" ? ok(code) : fail(err);
    });
  });
};

/** What {@link pinnedElevate} needs from outside (tests pass fakes). */
export interface PinDeps {
  /** Runs the elevated script (default: the PowerShell prompt). */
  run?: RunElevatedScript;
  /** The pinned hash for an exe (default: the `.sha256` file next to it). */
  readHash?: (exe: string) => Promise<string | undefined>;
  /** SHA-256 of a file (default: reads it). */
  hashFile?: (file: string) => Promise<string>;
  /** The protected folder (default: under Program Files). */
  adminDir?: string;
}

/**
 * An `Elevate` (see disk-mft.ts) that pins the exe: refuses when the hash file is missing or the exe already differs
 * from it, and otherwise starts the protected copy after the elevated step re-checks the copy's hash.
 *
 * @param d - Outside parts (tests).
 */
export function pinnedElevate(d: PinDeps = {}): (exe: string, args: string[]) => Promise<void> {
  return async (exe, args) => {
    const want = await (d.readHash ?? readPinnedHash)(exe);
    if (!want) throw new Error("The disk scanner has no pinned hash, so it was not started.");
    if ((await (d.hashFile ?? sha256OfFile)(exe).catch(() => "")) !== want) throw new Error("The disk scanner does not match its pinned hash, so it was not started.");
    const script = pinnedStartScript(exe, d.adminDir ?? defaultScanAdminDir(), want, args);
    const code = await (d.run ?? runElevatedScriptWithPowerShell)(script);
    if (code !== 0) throw new Error(code === PIN_MISMATCH_EXIT ? "The protected copy of the disk scanner did not match its hash." : `The elevated step failed (${code}).`);
  };
}
