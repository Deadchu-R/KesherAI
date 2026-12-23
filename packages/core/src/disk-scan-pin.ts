/**
 * The pin on the packed disk scanner (`resources/disk-scan/kesher-disk-scan.exe`), which runs with administrator
 * rights. The installer build records its SHA-256 inside the app ({@link writeScannerPin}). Before a run, one elevated
 * PowerShell copies the file into an administrators-only folder under Program Files, checks the copy and starts that
 * copy, so a program of the user cannot swap it between the check and the start.
 *
 * The hash leaves out what code signing changes after the build (the header's checksum, the signature and its
 * padding), so a signed build matches the same pin. Node built-ins only: electron-builder's `beforePack` imports it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/** The pin's file name in the app's `dist` folder. */
export const SCANNER_PIN_FILE = "disk-scan-pin.json";

/** The elevated script's exit code when the copy does not match the pin. */
export const SCANNER_MISMATCH_EXIT = 3;

/**
 * SHA-256 of a Windows program without its signature parts.
 *
 * @param file - The program's bytes.
 * @returns Lowercase hex.
 * @throws When the bytes are not a Windows program.
 */
export function programDigest(file: Buffer): string {
  const b = Buffer.from(file);
  const pe = b.length > 64 && b.readUInt16LE(0) === 0x5a4d ? b.readUInt32LE(60) : 0;
  if (!pe || pe + 24 + 152 > b.length || b.readUInt32LE(pe) !== 0x4550) throw new Error("not a Windows program");
  const opt = pe + 24;
  const signature = opt + (b.readUInt16LE(opt) === 0x20b ? 144 : 128);
  const at = b.readUInt32LE(signature);
  let end = at > 0 && at <= b.length ? at : b.length;
  b.fill(0, opt + 64, opt + 68);
  b.fill(0, signature, signature + 8);
  while (end > 0 && b[end - 1] === 0) end--;
  return createHash("sha256").update(b.subarray(0, end)).digest("hex");
}

/**
 * Records the scanner's hash for the installer. Without the scanner in this build, any older pin is removed.
 *
 * @param exe - The built scanner.
 * @param distDir - The desktop app's `dist` folder (packed into the app).
 */
export function writeScannerPin(exe: string, distDir: string): void {
  const pin = join(distDir, SCANNER_PIN_FILE);
  rmSync(pin, { force: true });
  if (!existsSync(exe)) return;
  mkdirSync(distDir, { recursive: true });
  writeFileSync(pin, JSON.stringify({ sha256: programDigest(readFileSync(exe)) }));
}

/**
 * The hash recorded for the packed scanner.
 *
 * @param resources - The app's resources folder.
 * @returns The hash, or undefined when there is none.
 */
export function readScannerPin(resources: string): string | undefined {
  for (const app of ["app.asar", "app"]) {
    try {
      const { sha256 } = JSON.parse(readFileSync(join(resources, app, "dist", SCANNER_PIN_FILE), "utf8")) as { sha256?: unknown };
      if (typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256)) return sha256;
    } catch {
      // not this layout
    }
  }
  return undefined;
}

/**
 * The PowerShell run once elevated: copy to `%ProgramFiles%\KesherAI\disk-scan\<hash>`, check the copy, start it.
 *
 * @param exe - The packed scanner (in a folder the user can write).
 * @param sha256 - The pinned hash.
 * @param args - The scanner's arguments (no double quotes).
 */
export function pinnedScannerScript(exe: string, sha256: string, args: readonly string[]): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("bad pin");
  // PowerShell reads the curly single quotes as quotes too.
  const q = (s: string) => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$want = '${sha256}'`,
    `function digest($p) { $b = [IO.File]::ReadAllBytes($p); $o = [BitConverter]::ToInt32($b, 60) + 24; $s = $o + $(if ([BitConverter]::ToUInt16($b, $o) -eq 0x20b) { 144 } else { 128 }); $at = [BitConverter]::ToUInt32($b, $s); $end = $(if ($at -gt 0 -and $at -le $b.Length) { [int]$at } else { $b.Length }); [Array]::Clear($b, $o + 64, 4); [Array]::Clear($b, $s, 8); while ($end -gt 0 -and $b[$end - 1] -eq 0) { $end-- }; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b, 0, $end)).Replace('-', '').ToLower() }`,
    `$dir = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'KesherAI\\disk-scan\\${sha256.slice(0, 16)}'`,
    `New-Item -ItemType Directory -Force -Path $dir | Out-Null`,
    `$to = Join-Path $dir 'kesher-disk-scan.exe'`,
    // A journal watch may still hold an earlier copy open: a matching one is left as it is.
    `if (-not (Test-Path -LiteralPath $to) -or (digest $to) -ne $want) { Copy-Item -LiteralPath ${q(exe)} -Destination $to -Force }`,
    `if ((digest $to) -ne $want) { Remove-Item -LiteralPath $to -Force; exit ${SCANNER_MISMATCH_EXIT} }`,
    `Start-Process -FilePath $to -ArgumentList ${q(args.map((a) => `"${a}"`).join(" "))} -WindowStyle Hidden`,
  ].join("; ");
}

/**
 * The outer command: one Windows prompt for the script. It waits for the script only (`-Wait` would also wait for the
 * scanner it starts, which may watch for half an hour) and returns its exit code.
 *
 * @param script - {@link pinnedScannerScript}.
 */
export function pinnedScannerCommand(script: string): { file: string; args: string[] } {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", `$p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'; $p.WaitForExit(); exit $p.ExitCode`] };
}
