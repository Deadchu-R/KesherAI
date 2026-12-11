/**
 * Bridge to the Rust parallel work-stealing directory scanner (`kesher-disk-scanner`).
 *
 * Spawns the native binary built from `native/disk-scanner/` and parses its JSON output
 * into the same shape used by `disk-index.ts`. Falls back to the Node walker when the
 * binary is missing (first run before `cargo build --release`).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface NativeDuplicate {
  hash: string;
  size: number;
  files: string[];
}

export interface NativeScanResult {
  root: string;
  ms: number;
  entries: number;
  duplicates: NativeDuplicate[];
}

const here = fileURLToPath(new URL(".", import.meta.url));

function binaryPath(): string {
  const base = join(here, "disk-scanner");
  if (process.platform === "win32") return join(base, "target", "release", "kesher-disk-scanner.exe");
  return join(base, "target", "release", "kesher-disk-scanner");
}

/**
 * Runs the Rust scanner against `root`. Resolves with the parsed result, or rejects
 * when the binary is absent or exits non-zero. The caller decides whether to fall back.
 */
export async function runNativeScanner(
  root: string,
  o: { minBytes?: number; maxFiles?: number } = {},
): Promise<NativeScanResult> {
  const bin = binaryPath();
  if (!existsSync(bin)) throw new Error(`Native scanner not built at ${bin}`);
  const args: string[] = [root];
  if (o.minBytes !== undefined) args.push("--min-bytes", String(o.minBytes));
  if (o.maxFiles !== undefined) args.push("--max-files", String(o.maxFiles));

  return await new Promise<NativeScanResult>((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`scanner exited ${code}: ${err.trim()}`));
      try {
        resolve(JSON.parse(out) as NativeScanResult);
      } catch (e) {
        reject(e);
      }
    });
  });
}