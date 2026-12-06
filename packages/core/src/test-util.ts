/**
 * Small helpers for tests that touch the disk or wait for background work, so they pass on Windows CI too.
 *
 * Windows holds a file for a moment after git, an antivirus or a just-closed handle touched it (EPERM / EBUSY on
 * rename, rmdir or open), and a background write still running at cleanup makes `rm` of a temp folder fail. Fixed
 * sleeps (`setTimeout(r, 30)`) are too short on a slow runner. Use these instead.
 */
import { rm } from "node:fs/promises";

const BUSY = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/**
 * Runs `f` again while it fails with a Windows "file is busy" error (EPERM, EBUSY, EACCES, ENOTEMPTY); any other
 * error, or the last try's error, is thrown.
 *
 * @param f - The step to run (a rename, rm, writeFile…).
 * @param tries - How many times to try in all (default 10).
 * @param delayMs - The wait before the first retry; each next wait is longer by the same amount (default 50).
 */
export async function retry<T>(f: () => Promise<T>, tries = 10, delayMs = 50): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= tries || !BUSY.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
      await new Promise((ok) => setTimeout(ok, delayMs * i));
    }
  }
}

/**
 * Deletes a temp folder or file (recursive, missing is fine), retrying while Windows still holds a file in it.
 *
 * @param path - The folder or file to delete.
 */
export function rmRetry(path: string): Promise<void> {
  return retry(() => rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
}

/**
 * Polls until `cond` is true, instead of a fixed sleep; throws after `timeoutMs` so a real failure still shows.
 *
 * @param cond - Checked every `stepMs`; may be async.
 * @param timeoutMs - How long to wait at most (default 5000).
 * @param stepMs - The pause between checks (default 10).
 */
export async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 5000, stepMs = 10): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`waitFor: still false after ${timeoutMs} ms`);
    await new Promise((ok) => setTimeout(ok, stepMs));
  }
}

/** Turns Windows line endings (CRLF, as git writes with autocrlf) into `\n`, for comparing text read from disk. */
export const lf = (s: string): string => s.replace(/\r\n/g, "\n");
