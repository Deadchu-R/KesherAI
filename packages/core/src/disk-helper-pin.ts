/**
 * Pins the elevated disk-scan helper. `resources/disk-scan` is a folder the user's own programs can write in, so a
 * program could swap the exe before the Windows prompt. Like cpu-temp.ts, the one elevated step copies the exe into
 * the protected KesherAI folder under Program Files, checks the copy's SHA-256, and only then starts the copy. The hash
 * is also checked here first, so a swapped exe is refused before any prompt.
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The elevated script's exit code when the copy does not match the checked hash. */
export const PIN_MISMATCH_EXIT = 87;

/** SHA-256 (lowercase hex) of a file. */
export function sha256OfFile(file: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (c) => h.update(c)).on("error", fail).on("end", () => ok(h.digest("hex")));
  });
}

/** The protected folder (under Program Files) that holds the copy. */
export function protectedHelperDir(programFiles: string | undefined = process.env["ProgramFiles"]): string {
  return join(programFiles || "C:\\Program Files", "KesherAI", "disk-scan");
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The PowerShell run elevated: copy, check the copy's hash, start the copy (already elevated, it stays on its own).
 * Only constants and checked values go in: a 64-hex hash and arguments without quotes.
 */
export function pinScript(src: string, destDir: string, name: string, sha256: string, args: string[]): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("The helper's SHA-256 is not valid.");
  if (args.some((a) => a.includes('"') || a.endsWith("\\"))) throw new Error("unsafe argument");
  const joined = args.map((a) => `"${a}"`).join(" ");
  return [
    "$ErrorActionPreference = 'Stop'",
    `$dir = ${psQuote(destDir)}; $to = Join-Path $dir ${psQuote(name)}`,
    "New-Item -ItemType Directory -Force -Path $dir | Out-Null",
    `Copy-Item -LiteralPath ${psQuote(src)} -Destination $to -Force`,
    `if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash.ToLower() -ne ${psQuote(sha256)}) { Remove-Item -LiteralPath $to -Force; exit ${PIN_MISMATCH_EXIT} }`,
    `Start-Process -FilePath $to -ArgumentList ${psQuote(joined)} -WindowStyle Hidden`,
  ].join("; ");
}

/** Runs a script elevated and waits for it; resolves with its exit code. */
export type RunElevatedScript = (script: string) => Promise<number>;

/** Shows the Windows prompt for a script (one prompt) and returns the script's exit code. */
export const runScriptWithPrompt: RunElevatedScript = (script) => {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const command = `$p = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}' -Verb RunAs -WindowStyle Hidden -PassThru -Wait; exit $p.ExitCode`;
  return new Promise((ok, fail) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 120_000 }, (err) => {
      if (!err) return ok(0);
      const code = (err as { code?: unknown }).code;
      if (typeof code === "number") return ok(code);
      fail(err);
    });
  });
};

/** What {@link pinnedElevate} depends on (all replaceable in tests). */
export interface PinDeps {
  /** SHA-256 of a file (tests replace it). */
  hash?: (file: string) => Promise<string>;
  /** The hash the helper must have, when one is known (a `.sha256` next to it, made at build). Default: that file. */
  expected?: (exe: string) => Promise<string | undefined>;
  /** Runs the elevated script (tests replace it with a fake launcher). */
  run?: RunElevatedScript;
  /** Where the protected copy goes. */
  destDir?: string;
}

const readSidecar = (exe: string) =>
  readFile(`${exe}.sha256`, "utf8").then(
    (t) => /^[0-9a-f]{64}/i.exec(t.trim())?.[0].toLowerCase(),
    () => undefined,
  );

/**
 * An `Elevate` (see disk-mft.ts) that pins the helper: refuses a file that differs from its recorded hash before any
 * prompt, then copies and re-checks it inside the elevated step. Rejects with a clear reason on a mismatch.
 */
export function pinnedElevate(deps: PinDeps = {}): (exe: string, args: string[]) => Promise<void> {
  const hash = deps.hash ?? sha256OfFile;
  const expected = deps.expected ?? readSidecar;
  const run = deps.run ?? runScriptWithPrompt;
  return async (exe, args) => {
    const sha = (await hash(exe)).toLowerCase();
    const want = await expected(exe);
    if (want && want !== sha) throw new Error("The disk-scan helper does not match its recorded SHA-256; it was changed, so it was not started.");
    const name = exe.split(/[\\/]/).pop() ?? "kesher-disk-scan.exe";
    const code = await run(pinScript(exe, deps.destDir ?? protectedHelperDir(), name, sha, args));
    if (code === PIN_MISMATCH_EXIT) throw new Error("The disk-scan helper changed while the prompt was open (the copy does not match its SHA-256); it was not started.");
    if (code !== 0) throw new Error(`The elevated step failed (exit ${code}).`);
  };
}
