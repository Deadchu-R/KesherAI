/**
 * Pins the elevated disk-scan helper. `resources/disk-scan` is a folder the user's own programs can write in, so a
 * program of the user could swap `kesher-disk-scan.exe` before the Windows prompt. The one elevated step therefore
 * copies the helper into the administrators-only `%ProgramFiles%\KesherAI\disk-scan`, checks the COPY's SHA-256 against
 * the value recorded at build time (`kesher-disk-scan.exe.sha256` beside the packed helper), refuses on a mismatch, and
 * starts the copy with `--out` inside that protected folder (a path no program of the user can pre-create or link).
 * The same hash is also checked before the prompt, so a swapped file never reaches the elevation.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { win32 } from "node:path";
import { elevatedCommand, PROMPT_WAIT_MS } from "./cpu-temp.js";

/** The recorded hash sits beside the packed helper: `kesher-disk-scan.exe.sha256`. */
export const PIN_SUFFIX = ".sha256";

/** Exit code of the elevated script when the copied helper does not match the recorded hash. */
export const PIN_MISMATCH_EXIT = 3;

/** The administrators-only folder the helper runs from: `%ProgramFiles%\KesherAI\disk-scan`. */
export function adminScanDir(env: NodeJS.ProcessEnv = process.env): string {
  return `${env.ProgramFiles || "C:\\Program Files"}\\KesherAI\\disk-scan`;
}

/** The protected folder the pinned helper writes its files in (the server only reads there). */
export function pinnedOutDir(env: NodeJS.ProcessEnv = process.env): string {
  return `${adminScanDir(env)}\\out`;
}

/** The recorded hash from the build (hex, lowercase), or undefined when missing or not a SHA-256. */
export async function readRecordedHash(binary: string, read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")): Promise<string | undefined> {
  const text = await read(binary + PIN_SUFFIX).catch(() => "");
  return /^\s*([0-9a-f]{64})(\s|$)/i.exec(text)?.[1]?.toLowerCase();
}

/** The SHA-256 of a file (hex, lowercase). */
export async function sha256Of(file: string): Promise<string> {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

/** Why the helper must not be elevated, or undefined when it matches the build's recorded hash. */
export async function unpinnedReason(binary: string, hash: (f: string) => Promise<string> = sha256Of, read?: (p: string) => Promise<string>): Promise<string | undefined> {
  const want = await readRecordedHash(binary, read);
  if (!want) return "no recorded SHA-256 for the disk-scan helper";
  const got = await hash(binary).catch(() => undefined);
  if (!got) return "the disk-scan helper could not be read";
  return got === want ? undefined : "the disk-scan helper does not match the SHA-256 recorded at build time";
}

/** A PowerShell single-quoted literal (control characters are refused, so a value cannot add a line). */
function q(s: string): string {
  if ([...s].some((c) => c.charCodeAt(0) < 32)) throw new Error("unsafe value");
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * The script the one elevated step runs: ends an earlier watch, empties the protected output folder, copies the helper,
 * checks the copy's hash (exit {@link PIN_MISMATCH_EXIT} and the copy is deleted on a mismatch), starts the copy.
 */
export function pinScript(o: { source: string; sha256: string; letter: string; watchMinutes: number; stopWaitSeconds: number; env?: NodeJS.ProcessEnv }): string {
  const dir = adminScanDir(o.env);
  const out = pinnedOutDir(o.env);
  const base = win32.join(out, o.letter.toLowerCase());
  const args = `index --root ${o.letter}: --out "${base}.json" --watch-minutes ${Math.max(0, Math.trunc(o.watchMinutes))}`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$dir = ${q(dir)}; $out = ${q(out)}; $exe = Join-Path $dir 'kesher-disk-scan.exe'`,
    "New-Item -ItemType Directory -Force -Path $dir | Out-Null",
    // An earlier watch runs from the same copy: it is asked to stop (it looks every 5 s) before the copy is replaced.
    `if (Test-Path -LiteralPath $out) { New-Item -ItemType File -Force -Path (Join-Path $out ${q(o.letter.toLowerCase() + ".stop")}) | Out-Null; Start-Sleep -Seconds ${Math.max(0, Math.trunc(o.stopWaitSeconds))}; Remove-Item -LiteralPath $out -Recurse -Force }`,
    "New-Item -ItemType Directory -Force -Path $out | Out-Null",
    `Copy-Item -LiteralPath ${q(o.source)} -Destination $exe -Force`,
    `if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower() -ne ${q(o.sha256)}) { Remove-Item -LiteralPath $exe -Force; exit ${PIN_MISMATCH_EXIT} }`,
    `Start-Process -FilePath $exe -ArgumentList ${q(args)} -WindowStyle Hidden`,
    "exit 0",
  ].join("\n");
}

/** Runs the elevated command and rejects on a non-zero exit (tests replace it; they never start a real elevated program). */
export type RunElevated = (file: string, args: string[]) => Promise<void>;

/** The real runner: one Windows prompt. */
export const runElevatedReal: RunElevated = (file, args) =>
  new Promise((ok, fail) => {
    execFile(file, args, { windowsHide: true, timeout: PROMPT_WAIT_MS }, (err) => {
      if (!err) return ok();
      const code = (err as { code?: unknown }).code;
      fail(new Error(code === PIN_MISMATCH_EXIT ? "the copied disk-scan helper does not match the recorded SHA-256" : "the elevated step did not finish"));
    });
  });

/**
 * Checks the helper, then starts the pinned copy through one elevated step.
 *
 * @returns The protected folder the helper's files are in.
 * @throws With the reason when the helper is not the recorded one (nothing is elevated then) or the step fails.
 */
export async function launchPinned(o: { binary: string; letter: string; watchMinutes?: number; stopWaitMs?: number; env?: NodeJS.ProcessEnv; run?: RunElevated; hash?: (f: string) => Promise<string>; read?: (p: string) => Promise<string> }): Promise<{ outDir: string }> {
  const reason = await unpinnedReason(o.binary, o.hash, o.read);
  if (reason) throw new Error(reason);
  const sha256 = (await readRecordedHash(o.binary, o.read))!;
  const script = pinScript({ source: o.binary, sha256, letter: o.letter, watchMinutes: o.watchMinutes ?? 0, stopWaitSeconds: Math.ceil((o.stopWaitMs ?? 7000) / 1000), env: o.env });
  const cmd = elevatedCommand(script);
  await (o.run ?? runElevatedReal)(cmd.file, cmd.args);
  return { outDir: pinnedOutDir(o.env) };
}
