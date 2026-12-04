/**
 * "Publish to folder" for the Designs tab (docs/GEMINI_MCP.md, "Designs"): writes a finished design as a folder Claude
 * can read from a place it already has access to. Per design: `<publishDir>/<id>/` with `board.html`, the screenshots
 * that exist (`desktop.png`, `phone.png`) and `meta.json` (id, title, state, time). The folder of one design is never
 * written into by another: a name clash gets the next free name (`<id>-2`), decided by the `id` in `meta.json`.
 *
 * Also the setting of where the folder is (default `~/.kesher/design-publish`) and the listing of boards the Gemini
 * design intake saved (`tools/design/incoming/`, gemini-reader.ts `saveDesign`).
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve, sep } from "node:path";

/** One design to write. */
export interface PublishEntry {
  /** A safe name: letters, digits, dot, dash, underscore (checked by {@link folderNameOf}). */
  id: string;
  title: string;
  /** The design's state in the app when it was written ("accepted", "from-gemini", ...). */
  state: string;
  /** The board's page. */
  html: string;
  /** The screenshots that exist, by file name (`desktop.png`, `phone.png`). A missing one is simply not written. */
  shots?: Record<string, Buffer | undefined>;
}

/** What a write did. */
export interface PublishResult {
  /** The design's folder: `<publishDir>/<name>`. */
  path: string;
  /** The folder's name (the id, or `<id>-N` after a clash). */
  name: string;
  /** ISO time written. */
  at: string;
  /** The files written. */
  files: string[];
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const SHOT_NAMES = new Set(["desktop.png", "phone.png"]);

/** The default folder: `~/.kesher/design-publish` (the user's home, whatever it is on this PC). */
export function defaultPublishDir(): string {
  return join(homedir(), ".kesher", "design-publish");
}

/**
 * Checks a folder the user typed: `~` and `~/x` are the home folder, the rest must be an absolute path (a remote
 * caller cannot make the PC write somewhere relative to its own working folder) and not a filesystem root.
 *
 * @param input - The path as typed.
 * @returns The normalized absolute path.
 * @throws With statusCode 400 when it is empty, relative, has a control character or is a root.
 */
export function cleanPublishDir(input: unknown): string {
  const bad = (m: string) => Object.assign(new Error(m), { statusCode: 400 });
  if (typeof input !== "string") throw bad("Give a folder path.");
  // eslint-disable-next-line no-control-regex
  const raw = input.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (!raw || raw.length > 400) throw bad("Give a folder path (up to 400 characters).");
  const full = raw === "~" ? homedir() : raw.startsWith("~/") || raw.startsWith("~\\") ? join(homedir(), raw.slice(2)) : raw;
  if (!isAbsolute(full)) throw bad("The folder must be an absolute path (or start with ~/).");
  const dir = resolve(normalize(full));
  if (dir === resolve(dir, "..")) throw bad("Pick a folder, not the drive's root.");
  return dir;
}

/** @returns The id when it is a safe folder name, else throws with statusCode 400. */
function folderNameOf(id: string): string {
  if (!SAFE_ID.test(id) || id.includes("..")) throw Object.assign(new Error("Not a valid design id."), { statusCode: 400 });
  return id;
}

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

/** The `id` a folder's meta.json names, or undefined (no meta.json, or not ours). */
async function ownerOf(dir: string): Promise<string | undefined> {
  try {
    const m = JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as { id?: unknown };
    return typeof m.id === "string" ? m.id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes one design into `<publishDir>/<id>/`. The folder is claimed with a plain `mkdir` (it fails when it exists), so a
 * race or a clash cannot write into another design's folder: a folder whose meta.json names this same id is reused (a
 * repeat publish refreshes it); any other existing folder makes this one `<id>-2`, `<id>-3`, ...
 *
 * @param publishDir - The publish folder (made when missing).
 * @param entry - The design.
 * @param now - The clock (ms), for tests.
 * @returns Where it went.
 * @throws With statusCode 400 for an unsafe id; file errors pass through.
 */
export async function writeBoardFolder(publishDir: string, entry: PublishEntry, now: () => number = Date.now): Promise<PublishResult> {
  const base = folderNameOf(entry.id);
  await mkdir(publishDir, { recursive: true });
  let name = base;
  let dir = "";
  for (let n = 1; n < 1000; n++) {
    name = n === 1 ? base : `${base}-${n}`;
    dir = join(publishDir, name);
    const made = await mkdir(dir).then(() => true, (e: NodeJS.ErrnoException) => { if (e.code === "EEXIST") return false; throw e; });
    if (made || (await ownerOf(dir)) === entry.id) break;
    if (n === 999) throw Object.assign(new Error("Too many folders with this name."), { statusCode: 409 });
  }
  const at = new Date(now()).toISOString();
  const files: string[] = [];
  await writeAtomic(join(dir, "board.html"), entry.html);
  files.push("board.html");
  for (const [file, data] of Object.entries(entry.shots ?? {})) {
    if (!data || !SHOT_NAMES.has(file)) continue;
    await writeAtomic(join(dir, file), data);
    files.push(file);
  }
  // A screenshot an earlier publish wrote but that is gone now must not stay beside a newer board.
  for (const file of SHOT_NAMES) if (!files.includes(file)) await rm(join(dir, file), { force: true });
  await writeAtomic(join(dir, "meta.json"), JSON.stringify({ id: entry.id, title: entry.title, state: entry.state, time: at }, null, 1));
  files.push("meta.json");
  return { path: dir, name, at, files };
}

/** A board the Gemini design intake saved. */
export interface IncomingBoard {
  /** `gemini-<file name without .html>`, the id its folder gets. */
  id: string;
  /** The file name. */
  file: string;
  /** The title: the file name without extension, `-` as spaces. */
  title: string;
  /** True for a cut-off block (`.PARTIAL.html`). */
  partial: boolean;
  /** ISO time the file was saved. */
  savedAt: string;
}

/**
 * Lists the boards the Gemini design intake saved, newest first. Folders that do not exist are skipped.
 *
 * @param dirs - The intake folders (`tools/design/incoming/`, or `design-incoming/` beside the research).
 */
export async function listIncoming(dirs: readonly string[]): Promise<IncomingBoard[]> {
  const out: IncomingBoard[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const file of await readdir(dir).catch(() => [] as string[])) {
      if (!file.endsWith(".html") || seen.has(file)) continue;
      const info = await stat(join(dir, file)).catch(() => undefined);
      if (!info?.isFile()) continue;
      const stem = file.slice(0, -".html".length);
      const id = `gemini-${stem.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100)}`;
      if (!SAFE_ID.test(id)) continue;
      seen.add(file);
      out.push({ id, file, title: stem.replace(/\.PARTIAL$/, "").replace(/[-_]+/g, " ").trim(), partial: file.endsWith(".PARTIAL.html"), savedAt: info.mtime.toISOString() });
    }
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.file.localeCompare(b.file));
}

/**
 * Reads one intake board by its file name (a bare name: no separators, no `..`).
 *
 * @param dirs - The intake folders.
 * @param file - The file name as {@link listIncoming} gave it.
 * @returns The page, or undefined when there is no such file.
 */
export async function readIncoming(dirs: readonly string[], file: string): Promise<string | undefined> {
  if (!file.endsWith(".html") || file.includes(sep) || file.includes("/") || file.includes("..")) return undefined;
  for (const dir of dirs) {
    const html = await readFile(join(dir, file), "utf8").catch(() => undefined);
    if (html !== undefined) return html;
  }
  return undefined;
}
