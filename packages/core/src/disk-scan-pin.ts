/**
 * Pins the elevated disk-scan helper before its Windows (UAC) prompt, the way cpu-temp.ts pins its program.
 *
 * `resources/disk-scan` is a folder the user's own programs can write to, so a program running as the user could swap
 * `kesher-disk-scan.exe` before the prompt and get it started with the highest rights. Before an elevated start:
 * the exe is copied to a protected folder (`%ProgramFiles%\KesherAI\disk-scan`, made by the installer, so a program
 * of the user cannot change the copy), the COPY is hashed (SHA-256), and the hash must be the one shipped with the
 * release. The copy is what gets started, so nothing can be swapped between the check and the start. A mismatch is
 * refused with a clear error and the copy is removed.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";

/** The build-time SHA-256 (lower-case hex) of the helper, and the protected folder to run it from. */
export interface DiskScanPin {
  sha256: string;
  protectedDir: string;
}

/** Thrown when the helper does not match the shipped hash (or cannot be checked). Nothing was started. */
export class DiskScanPinError extends Error {
  /** @param message - What was wrong (shown to the person). */
  constructor(message: string) {
    super(message);
    this.name = "DiskScanPinError";
  }
}

/** SHA-256 (hex) of a file's content. */
export async function sha256OfFile(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

/**
 * Copies the helper to the protected folder and checks the copy against the shipped hash.
 *
 * @param exe - The helper where it was found (not trusted).
 * @param pin - The shipped hash and the protected folder.
 * @returns The path of the checked copy: start THIS one elevated.
 * @throws DiskScanPinError when the hash differs or the copy cannot be made or read.
 */
export async function pinDiskScanner(exe: string, pin: DiskScanPin): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) throw new DiskScanPinError("The disk scanner's shipped hash is missing or not valid; it was not started.");
  const target = join(pin.protectedDir, basename(exe));
  try {
    await mkdir(pin.protectedDir, { recursive: true });
    await copyFile(exe, target);
    if ((await sha256OfFile(target)) === pin.sha256) return target;
  } catch (err) {
    await rm(target, { force: true }).catch(() => undefined);
    throw new DiskScanPinError(`The disk scanner could not be checked (${(err as Error).message}); it was not started.`);
  }
  await rm(target, { force: true }).catch(() => undefined);
  throw new DiskScanPinError("The disk scanner does not match the one shipped with this release (it may have been replaced); it was not started.");
}
