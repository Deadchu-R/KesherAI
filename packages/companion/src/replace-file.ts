/** A copy of packages/shared/src/replace-file.ts: the Companion uses Node built-ins only, so it cannot import it. Keep both the same. */
import { rename } from "node:fs/promises";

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
 * Puts a finished temporary file in place of the real one. Windows refuses to replace a file another reader has open
 * at that moment (EPERM / EBUSY), so it tries again a few times before giving up.
 *
 * @param tmp - The finished temporary file (or folder).
 * @param file - The file (or folder) it replaces.
 */
export async function replaceFile(tmp: string, file: string): Promise<void> {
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
