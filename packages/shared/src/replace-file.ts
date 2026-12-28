import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

const BUSY = ["EPERM", "EBUSY", "EACCES"];
let counter = 0;

/**
 * A temporary name beside `file` that no other write can pick: the process id plus a counter that goes up on every
 * call. Two saves of the same file at once therefore never write to, or rename away, the same temporary file.
 *
 * @param file - The file the temporary one will replace.
 * @returns A path in the same folder (the same drive, so the rename is one step).
 */
export function uniqueTmp(file: string): string {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return `${file}.${process.pid}-${counter}.tmp`;
}

/**
 * Makes the drive hold what was written to a file. Without this a power cut after the rename can leave the new name
 * pointing at a file full of zeros. A folder, or a file this user may not write, is left as it is.
 *
 * @param file - The file.
 * @throws Error when the drive refuses the data (full, failing).
 */
async function flush(file: string): Promise<void> {
  const handle = await open(file, "r+").catch(() => undefined);
  if (!handle) return;
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Also saves the folder's own list of names (the rename) on Linux and macOS; Windows cannot open a folder for that. */
async function flushFolder(folder: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(folder, "r").catch(() => undefined);
  if (!handle) return;
  await handle.sync().catch(() => undefined);
  await handle.close();
}

/**
 * Puts a finished temporary file in place of the real one. Windows refuses to replace a file another reader has open
 * at that moment (EPERM / EBUSY), so it tries again a few times before giving up. The temporary file is flushed to the
 * drive first.
 *
 * @param tmp - The finished temporary file (or folder).
 * @param file - The file (or folder) it replaces.
 */
export async function replaceFile(tmp: string, file: string): Promise<void> {
  await flush(tmp);
  await replaceRetrying(tmp, file);
}

/** The rename, tried again while Windows says the file is busy. */
async function replaceRetrying(tmp: string, file: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rename(tmp, file);
      return;
    } catch (e) {
      if (i >= 20 || !BUSY.includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      await new Promise((ok) => setTimeout(ok, 25 + i * 25));
    }
  }
}

/**
 * The safe save: a temporary file in the same folder, flushed to the drive, then renamed over the old one. A crash, a
 * full drive or a power cut leaves the old content or the new one, never half a file. The folder must exist.
 *
 * @param file - The file to write.
 * @param data - Its new content.
 * @param opts - Options.
 * @param opts.mode - Its permissions (0o600: only this user). By default those of the file it replaces.
 * @throws Error when the file cannot be written; the old one is then as it was.
 */
export async function writeFileSafe(file: string, data: string | Uint8Array, opts: { mode?: number } = {}): Promise<void> {
  const mode = opts.mode ?? (await stat(file).then((s) => s.mode & 0o777, () => undefined));
  const tmp = uniqueTmp(file);
  try {
    const handle = await open(tmp, "w", mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceRetrying(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
  await flushFolder(dirname(file));
}

/**
 * {@link writeFileSafe} for code that cannot wait. Windows: a busy file fails at once after a few tries.
 *
 * @param file - The file to write.
 * @param data - Its new content.
 * @param opts - Options.
 * @param opts.mode - Its permissions.
 */
export function writeFileSafeSync(file: string, data: string | Uint8Array, opts: { mode?: number } = {}): void {
  const tmp = uniqueTmp(file);
  try {
    const fd = openSync(tmp, "w", opts.mode);
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let i = 0; ; i++) {
      try {
        renameSync(tmp, file);
        return;
      } catch (e) {
        if (i >= 20 || !BUSY.includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
