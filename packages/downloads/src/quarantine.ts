/**
 * Quarantine for downloads that failed their hash check. A corrupt file is not deleted at once and never left where
 * a model is looked for: it is moved (a rename on the same drive, no copy) into a quarantine folder with a note
 * beside it (what was expected and what came, from where, when), so a bad mirror or a disk fault can be looked into.
 * Files there are kept for a few days and then removed by {@link pruneQuarantine}. Its names end in `.bad`, so no
 * model scanner lists them.
 */
import { mkdir, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** What is written beside a quarantined file (`<name>.json`). */
export interface QuarantineNote {
  /** The file's name as it was going to be (no folder). */
  file: string;
  /** Where it was downloaded from (query string and fragment left out: they can hold a signed token). */
  url: string;
  expected: string;
  actual: string;
  size: number;
  /** ISO time. */
  at: string;
}

/** How long quarantined files are kept (7 days). */
export const QUARANTINE_KEEP_MS = 7 * 24 * 3600_000;

/**
 * The address without its query string and fragment (a CDN's signed link carries its token there).
 *
 * @param url - A download address.
 * @returns The address to keep in a note.
 */
export function noteUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "";
  }
}

/**
 * Moves a file that failed its hash check into the quarantine folder, with a note.
 *
 * @param file - The bad file (e.g. the finished `.part`).
 * @param dir - The quarantine folder (on the same drive, so the move is a rename).
 * @param note - What to write beside it (`file` is the name it was going to have).
 * @returns The quarantined file's path, or undefined when it could not be moved (it is then deleted, never left as is).
 */
export async function quarantineFile(file: string, dir: string, note: Omit<QuarantineNote, "at" | "url"> & { url: string }): Promise<string | undefined> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `${basename(note.file).replace(/[^\w.-]+/g, "_").slice(0, 120)}.${stamp}.bad`;
  const target = join(dir, name);
  try {
    await mkdir(dir, { recursive: true });
    await rename(file, target);
  } catch {
    await unlink(file).catch(() => undefined);
    return undefined;
  }
  const full: QuarantineNote = { ...note, file: basename(note.file), url: noteUrl(note.url), at: new Date().toISOString() };
  await writeFile(`${target}.json`, JSON.stringify(full, null, 2), "utf8").catch(() => undefined);
  return target;
}

/**
 * Removes quarantined files (and their notes) older than the keep time.
 *
 * @param dir - The quarantine folder.
 * @param now - The time now (tests).
 * @param keepMs - How long to keep them.
 * @returns How many files were removed.
 */
export async function pruneQuarantine(dir: string, now = Date.now(), keepMs = QUARANTINE_KEEP_MS): Promise<number> {
  let n = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith(".bad")) continue;
    const p = join(dir, name);
    const st = await stat(p).catch(() => undefined);
    if (!st || now - st.mtimeMs < keepMs) continue;
    if (await unlink(p).then(() => true, () => false)) n++;
    await unlink(`${p}.json`).catch(() => undefined);
  }
  return n;
}
