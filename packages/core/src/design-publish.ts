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
import { access, constants, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve, sep } from "node:path";
import { replaceFile } from "./replace-file.js";
import { INDEX_FILE, ledgerView, newLedger, relPath, type DriveLedger, type DriveView } from "./design-drive-ledger.js";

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
  /** The folder's base name when it should not be the id (a batch uses `<screen>-<task>[-variant-n]`, see {@link batchFolderName}). */
  name?: string;
  /** More fields for meta.json (the batch writes screen, kind, task, variant, approved time and the batch id). `id`, `title`, `state` and `time` stay the writer's. */
  meta?: Record<string, string | number | boolean | undefined>;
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
/** Windows device names: a folder called `con`, `NUL.x`, `COM1`... cannot be made there (or means the device). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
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
  if (!SAFE_ID.test(id) || id.includes("..") || id.endsWith(".") || WINDOWS_RESERVED.test(id)) throw Object.assign(new Error("Not a valid design id."), { statusCode: 400 });
  return id;
}

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data);
  await replaceFile(tmp, file);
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
  folderNameOf(entry.id);
  const base = folderNameOf(entry.name ?? entry.id);
  await mkdir(publishDir, { recursive: true });
  let name = base;
  let dir = "";
  for (let n = 1; n < 1000; n++) {
    name = n === 1 ? base : `${base}-${n}`;
    dir = join(publishDir, name);
    const made = await mkdir(dir).then(() => true, (e: NodeJS.ErrnoException) => { if (e.code === "EEXIST") return false; throw e; });
    // A link (symlink or junction) in the publish folder is never written through, even one that names this id.
    if (made || (!(await lstat(dir)).isSymbolicLink() && (await ownerOf(dir)) === entry.id)) break;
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
  await writeAtomic(join(dir, "meta.json"), JSON.stringify({ ...entry.meta, id: entry.id, title: entry.title, state: entry.state, time: at }, null, 1));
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

/** What {@link checkPublishDir} found about the publish folder. */
export interface PublishDirCheck {
  /** The folder exists now. */
  exists: boolean;
  /** A file can be written there (or, when it does not exist yet, in its nearest existing parent so it can be made). */
  writable: boolean;
  /** Why not, in English (the UI shows it as is); empty when `writable`. */
  reason: string;
  /** The path looks like a Google Drive for desktop folder ("My Drive", "Google Drive"): a hint only, never a decision. */
  looksLikeDrive: boolean;
}

/** Folder names Google Drive for desktop uses for the synced drive (English, and the Hebrew name of "My Drive"). */
const DRIVE_FOLDER = /(^|[\\/])(My Drive|Google Drive|GoogleDrive|הכונן שלי)([\\/]|$)/i;

/**
 * Checks the publish folder. Without `probe` nothing is written (the folder's page uses it on every open); with `probe`
 * a small temporary file is written and removed, which is the only check that a synced folder (Google Drive for
 * desktop) really accepts files. The folder is made when missing and `probe` is set.
 *
 * @param dir - The absolute folder.
 * @param probe - Write and remove a probe file (used on save and before a batch).
 * @returns What was found; never throws.
 */
export async function checkPublishDir(dir: string, probe = false): Promise<PublishDirCheck> {
  const looksLikeDrive = DRIVE_FOLDER.test(dir);
  const info = await stat(dir).catch(() => undefined);
  if (info && !info.isDirectory()) return { exists: true, writable: false, reason: "This path is a file, not a folder.", looksLikeDrive };
  try {
    if (probe) {
      await mkdir(dir, { recursive: true });
      const file = join(dir, `.kesher-probe-${randomBytes(4).toString("hex")}.tmp`);
      await writeFile(file, "ok");
      await rm(file, { force: true });
      return { exists: true, writable: true, reason: "", looksLikeDrive };
    }
    // No write: ask the folder itself, or the nearest parent that exists (the folder is made on the first write).
    let at = dir;
    while (!(await stat(at).then((i) => i.isDirectory(), () => false))) {
      const up = resolve(at, "..");
      if (up === at) break;
      at = up;
    }
    await access(at, constants.W_OK);
    return { exists: !!info, writable: true, reason: "", looksLikeDrive };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const why = code === "EACCES" || code === "EPERM" ? "No permission to write in this folder." : code === "ENOSPC" ? "The disk is full." : code === "EROFS" ? "The folder is read-only." : "The folder cannot be written to.";
    return { exists: !!info, writable: false, reason: why, looksLikeDrive };
  }
}

/** A design's naming fields for the batch folder. */
export interface BatchNameInput {
  screen: string;
  /** The design task it answers, else the proposal id. */
  task: string;
  /** The variant's label (A, B, ...), when the call had variants. */
  variant?: string;
}

/** A path-safe piece: letters and digits (ASCII; Hebrew and other scripts are dropped), `-` between runs. */
function slug(text: string): string {
  return text.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * The folder name of a design in a batch: `<screen>-<task id>` and, for a variant, `-variant-<label>`. Two variants of
 * one task therefore never share a name; the screen part falls back to "design" when it has no ASCII letters. Always a
 * name {@link writeBoardFolder} accepts (at most 120 characters).
 */
export function batchFolderName(i: BatchNameInput): string {
  const screen = slug(i.screen).slice(0, 40) || "design";
  const task = slug(i.task).slice(0, 50) || "task";
  const variant = i.variant ? slug(i.variant).slice(0, 12) : "";
  return `${screen}-${task}${variant ? `-variant-${variant}` : ""}`;
}

/** A batch id such as `b-20261204T100000Z-3fa9`: sortable by time, unique enough for one PC. */
export function newBatchId(now: number): string {
  return `b-${new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}-${randomBytes(2).toString("hex")}`;
}

/** One design in a batch's index.json. */
export interface BatchIndexItem {
  /** The proposal id. */
  id: string;
  /** The design's folder name inside the publish folder. */
  folder: string;
  title: string;
  screen: string;
  kind: "new" | "change";
  task?: string;
  variant?: string;
  /** ISO time it was approved. */
  approvedAt?: string;
  /** The files written in its folder. */
  files: string[];
}

/** The top-level `<publishDir>/index.json`: the latest batch. */
export interface BatchIndex {
  batchId: string;
  /** ISO time the batch ran. */
  at: string;
  items: BatchIndexItem[];
  failed: Array<{ id: string; error: string }>;
}

/**
 * Writes `<publishDir>/index.json` (atomic). It lists the latest batch only; the design folders of earlier batches stay
 * where they are, each with its own meta.json (which names its `batch`).
 */
export async function writeBatchIndex(publishDir: string, index: BatchIndex): Promise<string> {
  await mkdir(publishDir, { recursive: true });
  const file = join(publishDir, "index.json");
  await writeAtomic(file, JSON.stringify(index, null, 1));
  return file;
}

/** The part of the signed-in Google Drive (google.ts `GoogleDrive`) the batch uses: KesherAI's existing `drive.file` upload, nothing else. */
export interface DriveTarget {
  /** Signed in to Google on this PC. */
  readonly connected: boolean;
  ensureFolder(name: string, fresh?: boolean, parent?: string): Promise<string>;
  uploadFile(path: string, folderId: string, onProgress?: undefined, name?: string): Promise<{ id: string; link: string; size: number }>;
  /** The folder chosen on the Google Drive card (undefined: the top of the Drive). */
  chosenFolder?(): Promise<string | undefined>;
}

/** What the optional Drive upload of a batch did (this run only; the whole batch is in the ledger, `design-drive-ledger.ts`). */
export interface DriveUpload {
  /** Files uploaded in this run. */
  uploaded: number;
  /** Files that did not go up, with the reason (the batch itself is already written locally). */
  failed: Array<{ file: string; error: string }>;
  /** The batch's folder in Drive, when it was made. */
  link?: string;
  /** Files an earlier run had already put in Drive (a retry skips them). */
  already?: number;
  /** Each design's folder in Drive and its board page, for the designs that have a folder there. */
  designs?: DriveView["designs"];
}

/** The top folder KesherAI makes in the user's Drive for design batches. */
export const DRIVE_TOP_FOLDER = "KesherAI designs";

/** A Drive link for a file: the one Google gave when it is a Drive page, else the file's own page. */
function fileLink(id: string, link: string): string {
  return /^https:\/\/drive\.google\.com\//.test(link) ? link : `https://drive.google.com/file/d/${id}/view`;
}

/**
 * Uploads a written batch to the user's own Google Drive with KesherAI's existing sign-in (`drive.file`: it only sees
 * what it makes): `KesherAI designs/<batch id>/<design folder>/<file>` and `index.json` in the batch folder. Each batch
 * and design folder is new, so nothing is overwritten or merged and nothing is deleted. Never throws: a failure is in
 * the result, because the local write already succeeded.
 *
 * With a `ledger` the run is resumable: folders and files an earlier run already made are used and skipped (no second
 * copy of a file, no second folder), and what this run does is written into the ledger for the next try.
 *
 * @param drive - The signed-in Drive.
 * @param batch - The batch id, the publish folder and what was written (each design's folder name and files).
 * @param ledger - The batch's record (changed in place); a throw-away one when none is given.
 */
export async function uploadBatchToDrive(drive: DriveTarget, batch: { id: string; dir: string; folders: ReadonlyArray<{ folder: string; files: readonly string[] }> }, ledger: DriveLedger = newLedger(batch.id, "", batch.folders)): Promise<DriveUpload> {
  const out: DriveUpload = { uploaded: 0, failed: [] };
  const done = (): DriveUpload => {
    const v = ledgerView(ledger);
    if (v.designs.length) out.designs = v.designs;
    return out;
  };
  const fail = (file: string, e: unknown): void => {
    const error = (e as Error).message;
    out.failed.push({ file, error });
    ledger.errors[file] = error.slice(0, 200);
  };
  try {
    if (!ledger.batchFolder) {
      const top = await drive.ensureFolder(DRIVE_TOP_FOLDER, false, await drive.chosenFolder?.());
      ledger.batchFolder = await drive.ensureFolder(batch.id, true, top);
    }
    out.link = `https://drive.google.com/drive/folders/${ledger.batchFolder}`;
  } catch (e) {
    out.failed.push({ file: DRIVE_TOP_FOLDER, error: (e as Error).message });
    return out;
  }
  const batchFolder = ledger.batchFolder;
  let already = 0;
  const send = async (parent: string, rel: string[], file: string): Promise<void> => {
    const key = rel.length ? relPath(rel.join("/"), file) : file;
    if (ledger.files[key]) {
      already++;
      return;
    }
    try {
      const r = await drive.uploadFile(join(batch.dir, ...rel, file), parent, undefined, file);
      ledger.files[key] = { id: r.id, link: fileLink(r.id, r.link), size: r.size };
      delete ledger.errors[key];
      out.uploaded++;
    } catch (e) {
      fail(key, e);
    }
  };
  await send(batchFolder, [], INDEX_FILE);
  for (const f of batch.folders) {
    let sub = ledger.folders[f.folder];
    if (!sub) {
      try {
        sub = await drive.ensureFolder(f.folder, true, batchFolder);
        ledger.folders[f.folder] = sub;
      } catch (e) {
        fail(f.folder, e);
        continue;
      }
    }
    for (const file of f.files) await send(sub, [f.folder], file);
  }
  if (already) out.already = already;
  return done();
}
