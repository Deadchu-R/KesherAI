/**
 * The writing side of a store that kesherd can own too (docs/KESHERD.md, "D2"): the lock both take around read, change
 * and write (kesher-core's `owned.rs` is the other half) and the write that leaves the old file or the new one.
 */
import { open, realpath, rm, stat } from "node:fs/promises";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/** How long to wait, and after how long a lock is taken for a crashed writer's. */
export interface FileLockOptions {
  /** Give up after this (default 35 s: longer than `staleMs`, so a left lock never needs a second try). */
  waitMs?: number;
  /** A lock this old was left by a crash (default 30 s). kesherd does not write when it got its own 10 s ago. */
  staleMs?: number;
}

/**
 * Runs `run` while holding `<file>.lock`. Only the app removes a left lock (kesherd never does), and it takes turns
 * itself, so two writers cannot remove each other's fresh one.
 *
 * @param file - The file the lock is for; its folder must exist.
 * @param run - The read, change and write.
 * @param o - The times.
 * @returns What `run` returns.
 * @throws Error when the lock stays taken or cannot be made.
 */
export async function withFileLock<T>(file: string, run: () => Promise<T>, o: FileLockOptions = {}): Promise<T> {
  const lock = `${file}.lock`;
  const start = Date.now();
  for (;;) {
    try {
      await (await open(lock, "wx")).close();
      break;
    } catch (e) {
      // Windows answers EPERM or EACCES for a lock that is being removed right now.
      const code = (e as NodeJS.ErrnoException).code ?? "";
      const waited = Date.now() - start;
      if (!["EEXIST", "EPERM", "EACCES"].includes(code) || (code !== "EEXIST" && waited > 2000)) throw e;
      const made = await stat(lock).then((s) => s.mtimeMs, () => undefined);
      // Either way from now: a clock that was set back must not keep the lock forever.
      if (made !== undefined && Math.abs(Date.now() - made) > (o.staleMs ?? 30_000)) await rm(lock, { force: true });
      else if (waited > (o.waitMs ?? 35_000)) throw new Error(`Another save is still running (${lock}). Try again.`);
      else await new Promise((ok) => setTimeout(ok, 5 + Math.random() * 20));
    }
  }
  try {
    return await run();
  } finally {
    await rm(lock, { force: true });
  }
}

/**
 * Writes a synced temporary file beside `file` and renames it over. A linked file is written through its link.
 *
 * @param file - The file to replace.
 * @param text - Its new content.
 * @param mode - The new file's mode (default: the system's).
 */
export async function writeDurable(file: string, text: string, mode?: number): Promise<void> {
  const real = await realpath(file).catch(() => file);
  const tmp = uniqueTmp(real);
  try {
    const handle = await open(tmp, "w", mode);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(tmp, real);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
