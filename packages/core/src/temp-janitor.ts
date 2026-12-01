/**
 * The temp janitor: deletes what KesherAI itself left in the system's temp folder (%TEMP% on Windows), soon after
 * start and then once a day. Added after drive C on the PC filled to 0 bytes (2026-12): every update had left its
 * installer there, and failed steps had left pictures, frames and download folders.
 *
 * Only KesherAI's own names are touched (see {@link isKesherTempName}): `kesher-…` files and folders, and KesherAI's
 * own release installers. Other programs' files are never deleted, whatever their age. Only the temp
 * folder's top level is looked at, links are never followed, and anything changed in the last 24 hours (the item, or
 * for a folder anything directly inside it) is left alone, so work in progress is safe.
 */
import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DAY = 24 * 3600_000;

/** The detached update script's progress file (updates.ts statusFile): tiny, and read across restarts. */
const KEEP = /^kesher-update-[0-9a-f]{10}\.json$/i;

/** KesherAI's own temp names: everything it makes there starts with `kesher-`. */
const OWN_PREFIX = /^kesher-/i;

/** KesherAI's own release files (the auto-update used to download them loose into the temp folder). */
const OWN_INSTALLER = /^KesherAI[- ](Setup[- ])?\d+\.\d+\.\d+([-.][\w.-]*)?\.(exe|exe\.blockmap|dmg|zip|AppImage|deb)$/i;

/**
 * Whether a name in the temp folder is one KesherAI made (and may therefore delete).
 *
 * @param name - A file or folder name at the temp folder's top level (no path).
 * @returns True only for KesherAI's own names.
 */
export function isKesherTempName(name: string): boolean {
  if (!name || name.includes("/") || name.includes("\\") || KEEP.test(name)) return false;
  return OWN_PREFIX.test(name) || OWN_INSTALLER.test(name);
}

/** What one sweep did. */
export interface SweepResult {
  /** Names deleted. */
  removed: string[];
  /** Bytes freed by the deleted files (folders count 0: walking them would cost more than it tells). */
  bytes: number;
  /** Names that matched and were old, but could not be deleted (in use, no permission). */
  failed: string[];
}

/**
 * The newest change time of a temp item: its own, and for a folder also that of everything directly inside it.
 *
 * @param path - The item.
 * @param isDir - Whether it is a folder.
 * @param own - Its own change time.
 */
async function newestChange(path: string, isDir: boolean, own: number): Promise<number> {
  if (!isDir) return own;
  let newest = own;
  for (const name of await readdir(path).catch(() => [] as string[])) {
    const t = await lstat(join(path, name)).then((s) => s.mtimeMs, () => 0);
    if (t > newest) newest = t;
  }
  return newest;
}

/**
 * Deletes KesherAI's own temp items not changed for `maxAgeMs`.
 *
 * @param o.dir - The temp folder (default: the system's).
 * @param o.now - The time now (tests give their own).
 * @param o.maxAgeMs - How old an item must be (default 24 hours).
 * @returns What was deleted.
 */
export async function sweepTemp(o: { dir?: string; now?: number; maxAgeMs?: number } = {}): Promise<SweepResult> {
  const dir = o.dir ?? tmpdir();
  const now = o.now ?? Date.now();
  const maxAge = o.maxAgeMs ?? DAY;
  const out: SweepResult = { removed: [], bytes: 0, failed: [] };
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!isKesherTempName(name)) continue;
    const path = join(dir, name);
    const st = await lstat(path).catch(() => undefined);
    // Links are never followed or deleted: a link named kesher-… could point anywhere.
    if (!st || st.isSymbolicLink() || !(st.isFile() || st.isDirectory())) continue;
    if (now - (await newestChange(path, st.isDirectory(), st.mtimeMs)) < maxAge) continue;
    try {
      await rm(path, { recursive: true, force: true });
      out.removed.push(name);
      if (st.isFile()) out.bytes += st.size;
    } catch {
      out.failed.push(name);
    }
  }
  return out;
}

/**
 * Starts the janitor: a sweep two minutes after start (not to slow the start), then every 24 hours.
 *
 * @param log - Where a sweep that deleted something is reported.
 * @param dir - The temp folder (default: the system's).
 */
export function startTempJanitor(log: (line: string) => void, dir?: string): void {
  const sweep = () =>
    void sweepTemp(dir ? { dir } : {})
      .then((r) => {
        if (r.removed.length || r.failed.length) log(`[temp] deleted ${r.removed.length} old KesherAI temp item(s) (${Math.round(r.bytes / 1048576)} MB in files)${r.failed.length ? `; ${r.failed.length} in use` : ""}`);
      })
      .catch(() => undefined);
  setTimeout(sweep, 120_000).unref?.();
  setInterval(sweep, DAY).unref?.();
}
