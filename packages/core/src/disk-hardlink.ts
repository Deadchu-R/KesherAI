/**
 * PC Health's disk manager: turns identical copies into hard links ("keep every name, store the bytes once").
 *
 * The duplicate finder (disk-dupes.ts) only finds. This is the gentler fix than removing the extra copies: every path
 * stays and opens the same content, but the bytes are stored once, so the space comes back and nothing is missing from
 * any folder. Checks, per extra copy, before anything changes:
 * - the path passes the never-delete guard ({@link guardPath}) and is a plain file (never a link, never a folder);
 * - it is on the same volume as the kept copy (a hard link cannot cross volumes) and is not already the same file;
 * - it has the size the finder saw and its bytes are identical to the kept copy's, compared again now (the finder's
 *   answer may be hours old);
 * then the link is made under a temporary name next to it and renamed over it (the old copy is replaced in one step, so
 * a failure leaves it as it was). Not undoable the way a quarantine is, but nothing is lost: both names show the same
 * bytes. A link shares permissions and the modified time, so the person is told that before choosing it.
 */
import { createReadStream } from "node:fs";
import { link, lstat, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { guardPath, type DiskEnv } from "./disk-rules.js";
import { replaceFile } from "./replace-file.js";

/** What happened to one extra copy. */
export interface LinkOutcome {
  path: string;
  /** `linked` (now shares the kept copy's bytes) or why it was left alone. */
  result: "linked" | "skipped";
  reason?: string;
  /** Bytes given back (0 when the copy was already a link to something else). */
  freed: number;
}

/**
 * Whether two files have identical bytes (streams both, stops at the first difference).
 *
 * @param a - First path.
 * @param b - Second path.
 */
export async function sameBytes(a: string, b: string): Promise<boolean> {
  const ia = createReadStream(a)[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const ib = createReadStream(b)[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  /** The next chunk of a stream, or undefined at its end. */
  const next = async (it: AsyncIterator<Buffer>): Promise<Buffer | undefined> => {
    const r = await it.next();
    return r.done ? undefined : r.value;
  };
  let ba: Buffer = Buffer.alloc(0);
  let bb: Buffer = Buffer.alloc(0);
  try {
    for (;;) {
      if (!ba.length) {
        const c = await next(ia);
        // The first file ended: equal only when the second has nothing more either.
        if (!c) return !bb.length && (await next(ib)) === undefined;
        ba = c;
      }
      if (!bb.length) {
        const c = await next(ib);
        if (!c) return false;
        bb = c;
      }
      const n = Math.min(ba.length, bb.length);
      if (!ba.subarray(0, n).equals(bb.subarray(0, n))) return false;
      ba = ba.subarray(n);
      bb = bb.subarray(n);
    }
  } finally {
    await ia.return?.();
    await ib.return?.();
  }
}

/**
 * Replaces each extra copy with a hard link to the kept one, after the checks above.
 *
 * @param keep - The copy that stays (the oldest in the finder's group).
 * @param extras - The other copies.
 * @param bytes - The size the finder saw for each copy.
 * @param e - The machine's places (for the guard).
 * @returns One outcome per extra copy, in order.
 */
export async function hardlinkCopies(keep: string, extras: string[], bytes: number, e: DiskEnv): Promise<LinkOutcome[]> {
  const out: LinkOutcome[] = [];
  const skip = (path: string, reason: string) => out.push({ path, result: "skipped", reason, freed: 0 });
  const kst = await lstat(keep, { bigint: true }).catch(() => undefined);
  const keepOk = guardPath(keep, e).ok && !!kst?.isFile() && Number(kst.size) === bytes;
  for (const path of extras) {
    if (!keepOk || !kst) {
      skip(path, "The kept copy is gone, changed or protected.");
      continue;
    }
    if (!guardPath(path, e).ok) {
      skip(path, "Protected place.");
      continue;
    }
    const st = await lstat(path, { bigint: true }).catch(() => undefined);
    if (!st) skip(path, "Not found any more.");
    else if (!st.isFile()) skip(path, "Not a plain file.");
    else if (Number(st.size) !== bytes) skip(path, "Changed since the search.");
    else if (st.dev !== kst.dev) skip(path, "On another drive (a link cannot cross drives).");
    else if (st.ino === kst.ino && st.ino !== 0n) skip(path, "Already the same file.");
    else if (!(await sameBytes(keep, path).catch(() => false))) skip(path, "Content is different now.");
    else {
      const tmp = join(dirname(path), `.kesher-link-${Math.random().toString(36).slice(2, 10)}`);
      try {
        await link(keep, tmp);
        await replaceFile(tmp, path);
        // A copy that already had other links keeps its bytes alive: nothing is given back for it.
        out.push({ path, result: "linked", freed: st.nlink > 1n ? 0 : bytes });
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => undefined);
        skip(path, (err as Error).message.slice(0, 120));
      }
    }
  }
  return out;
}
