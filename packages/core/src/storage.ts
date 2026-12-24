/**
 * Storage, like Android's Storage settings and Files by Google (asked for: "see everything, delete, and suggest
 * things like compressing"), inside PC Health:
 * - what takes the space, by kind (videos, pictures, music, documents, downloads, apps…), from the person's own
 *   folders;
 * - cards to clean in one press: large files, old downloads, installers already used, duplicates, old screenshots,
 *   videos that can be made smaller;
 * - every program on the computer, biggest first, with its own uninstaller.
 *
 * Safety: deleted files go to the Recycle Bin / Trash (they can be restored), never deleted outright. The page sends
 * only ids from the last scan (or of videos KesherAI compressed); each id is a file or program this computer listed,
 * so no outside path is acted on.
 * Only the person's own folders are scanned (never Windows or program folders). Uninstalling runs the program's
 * own uninstaller, which asks the person itself.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type { DriveKind, LocalDrive } from "./drives.js";
import { walkDrive, type DriveFileTag, type DriveWalk } from "./drive-scan.js";
import { runHeavy } from "./heavy-jobs.js";

/** What a file is. */
export type FileKind = "video" | "image" | "audio" | "document" | "archive" | "other";

/** One file the page may show and act on. */
export interface StorageFile {
  id: string;
  name: string;
  /** The folder, shortened for showing (home becomes ~). */
  folder: string;
  bytes: number;
  kind: FileKind;
  /** Last changed (ms). */
  mtime: number;
  /** Part of a project (Unreal, Unity, Godot, code): shown, but never chosen by "Select all". */
  inProject?: true;
}

/** One program on the computer. */
export interface InstalledApp {
  id: string;
  name: string;
  publisher?: string;
  bytes?: number;
  installed?: string;
  canUninstall: boolean;
  /** Where it comes from (Windows, Flatpak, Debian package). */
  source: "windows" | "flatpak" | "dpkg";
  /** The Windows drive it is installed on ("C:", "E:"), when known. */
  drive?: string;
}

/**
 * The Windows drive letter a path is on ("C:"), or undefined for network paths, relative paths and other systems.
 * Quotes and arguments around a command line are ignored (`"E:\Games\uninst.exe" /S` is on E:).
 *
 * @param path - A folder, file or command line.
 */
export function driveOf(path: string | undefined): string | undefined {
  const m = /^\s*"?([A-Za-z]):[\\/]/.exec(path ?? "");
  return m ? `${m[1]!.toUpperCase()}:` : undefined;
}

/** A cleaning card. */
export interface StorageCard {
  id: "large" | "old-downloads" | "installers" | "duplicates" | "screenshots" | "compress-videos" | "temp" | "caches" | "kesher-leftovers" | "kesher-models";
  files: StorageFile[];
  bytes: number;
}

/** One drive's scan (a drive other than the system's; the system drive's scan is the person's own folders). */
export interface DriveScan {
  id: string;
  label?: string;
  kind: DriveKind;
  totalBytes: number;
  freeBytes: number;
  /** The biggest top folders ("" = files at the drive's top). */
  folders: Array<{ name: string; bytes: number }>;
  /** The biggest files. */
  top: StorageFile[];
  cards: StorageCard[];
  /** The budget ran out or the scan was cancelled: sizes are at least these. */
  partial: boolean;
  cancelled?: true;
}

/** One scan's result. */
export interface StorageScan {
  at: string;
  /** Bytes by kind, and the person's folders' totals. */
  kinds: Record<FileKind, number>;
  folders: Array<{ name: string; bytes: number }>;
  /** The biggest files of each kind (for browsing). */
  top: Record<FileKind, StorageFile[]>;
  cards: StorageCard[];
  partial: boolean;
}

const EXT: Record<FileKind, RegExp> = {
  video: /^\.(mp4|mkv|mov|avi|wmv|webm|m4v|flv|mpg|mpeg|3gp|ts)$/i,
  image: /^\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?|raw|cr2|nef|arw|dng|psd)$/i,
  audio: /^\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|aiff?)$/i,
  document: /^\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|txt|md|rtf|csv|epub)$/i,
  archive: /^\.(zip|rar|7z|tar|gz|bz2|xz|iso|img|exe|msi|dmg|pkg|deb|rpm|appimage|apk)$/i,
  other: /$^/,
};
const INSTALLER = /\.(exe|msi|iso|dmg|pkg|deb|rpm|appimage|apk|zip|rar|7z)$/i;
const SCREENSHOT = /(screenshot|screen shot|צילום מסך|snip|capture)/i;
const DAY = 86_400_000;
/** Folders that hold tools' build output and caches, not the person's files. */
const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", "site-packages"]);
/** Inside a Unity or Unreal project: the engine's own rebuildable folders. */
const ENGINE_DIRS = new Set(["Library", "Temp", "Logs", "obj", "Intermediate", "DerivedDataCache", "Binaries", "Saved"]);
const MB = 1024 ** 2;
/** Folders whose files belong to a tool or an engine wherever they are (deleting them breaks something). */
const PROJECT_DIRS = new Set(["node_modules", "Library", "Intermediate", "DerivedDataCache", "Saved"]);

/**
 * Whether a folder is the root of a project (deleting its files breaks the project): an Unreal `.uproject`, a
 * Visual Studio `.sln`, Unity's Assets + ProjectSettings, Godot's project.godot, a package.json or a git repository.
 *
 * @param names - The names of the folder's entries (files and folders).
 */
export function isProjectRoot(names: Iterable<string>): boolean {
  const set = names instanceof Set ? (names as Set<string>) : new Set(names);
  if (set.has("project.godot") || set.has("package.json") || set.has(".git")) return true;
  if (set.has("Assets") && set.has("ProjectSettings")) return true;
  for (const n of set) if (/\.(uproject|sln)$/i.test(n)) return true;
  return false;
}

/** What kind a file name is. */
export function fileKind(name: string): FileKind {
  const e = extname(name);
  for (const k of ["video", "image", "audio", "document", "archive"] as const) if (EXT[k].test(e)) return k;
  return "other";
}

function run(file: string, args: string[], timeoutMs = 20_000): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * MB }, (err, stdout) => done({ code: err ? 1 : 0, out: String(stdout ?? "") }));
  });
}

/** The person's own folders (Windows' known folders, Linux's XDG user folders). */
export async function userFolders(home = homedir()): Promise<Array<{ name: string; path: string }>> {
  const names = ["Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music"];
  const out = new Map<string, string>(names.map((n) => [n, join(home, n)]));
  // The system's own records of moved folders apply to the real home only (a test gives its own).
  const real = resolve(home) === resolve(homedir());
  if (real && platform() === "linux") {
    const dirs = await readFile(join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "user-dirs.dirs"), "utf8").catch(() => "");
    const map: Record<string, string> = { DESKTOP: "Desktop", DOCUMENTS: "Documents", DOWNLOAD: "Downloads", PICTURES: "Pictures", VIDEOS: "Videos", MUSIC: "Music" };
    for (const m of dirs.matchAll(/^XDG_(\w+)_DIR="(.+)"$/gm)) {
      const n = map[m[1]!];
      if (n) out.set(n, m[2]!.replace(/^\$HOME/, home));
    }
  } else if (real && platform() === "win32") {
    // Known folders may be moved (to OneDrive or another drive).
    const ps = "[Environment]::GetFolderPath('Desktop');[Environment]::GetFolderPath('MyDocuments');[Environment]::GetFolderPath('MyPictures');[Environment]::GetFolderPath('MyVideos');[Environment]::GetFolderPath('MyMusic');(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path";
    const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps]);
    const [desk, docs, pics, vids, music, down] = r.out.split(/\r?\n/).map((s) => s.trim());
    for (const [n, p] of [["Desktop", desk], ["Documents", docs], ["Pictures", pics], ["Videos", vids], ["Music", music], ["Downloads", down]] as const) if (p) out.set(n, p);
  }
  const list = [...out].map(([name, path]) => ({ name, path: resolve(path) })).filter((f) => existsSync(f.path));
  // A folder inside another one (Pictures inside Documents) is counted once.
  return list.filter((f, i) => !list.some((g, j) => j !== i && f.path.startsWith(g.path + sep)));
}

/** Two files are the same: first and last 64 KB, then all of it. */
async function sameHash(path: string, size: number, full: boolean): Promise<string> {
  if (full) {
    return new Promise((done, fail) => {
      const h = createHash("sha1");
      createReadStream(path).on("data", (c) => h.update(c)).on("end", () => done(h.digest("hex"))).on("error", fail);
    });
  }
  const f = await open(path, "r");
  try {
    const n = Math.min(65536, size);
    const a = Buffer.alloc(n);
    const b = Buffer.alloc(n);
    await f.read(a, 0, n, 0);
    await f.read(b, 0, n, Math.max(0, size - n));
    return createHash("sha1").update(a).update(b).digest("hex");
  } finally {
    await f.close();
  }
}

/**
 * Whether a compressed copy looks whole enough for its original to go to the bin: it has bytes, it is smaller than
 * the original, and it is more than 1% of it (a copy that small is a broken or empty encode).
 *
 * @param originalBytes - The original video's size.
 * @param copyBytes - The compressed copy's size.
 */
export function copyLooksWhole(originalBytes: number, copyBytes: number): boolean {
  return copyBytes > 0 && copyBytes < originalBytes && copyBytes > originalBytes * 0.01;
}

/**
 * A media file's length in seconds from ffmpeg's own report ("Duration: 01:02:03.45"), or undefined when it has
 * none (not a video, or a broken file).
 *
 * @param ffmpegText - What ffmpeg printed (its stderr) about the file.
 */
export function parseDuration(ffmpegText: string): number | undefined {
  const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(ffmpegText);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : undefined;
}

/**
 * Whether a compressed copy plays about to the original's end: it opened as media and is at least 90% of the
 * original's length, less a second (streams the copy leaves out, like subtitles, can make the original a little longer).
 *
 * @param originalSeconds - The original's length (undefined when it could not be read).
 * @param copySeconds - The copy's length (undefined when it did not open as media).
 */
export function playsToEnd(originalSeconds: number | undefined, copySeconds: number | undefined): boolean {
  if (copySeconds === undefined || !(copySeconds > 0)) return false;
  return !originalSeconds || copySeconds >= originalSeconds * 0.9 - 1;
}

/** A compressed copy's name ("<name>.compressed.mp4", "<name>.compressed-2.mp4"); group 1 is the original's name. */
const COMPRESSED = /^(.*)\.compressed(?:-(\d+))?\.mp4$/i;

/**
 * Pairs videos with the compressed copies KesherAI left beside them in the same folder (from an earlier session,
 * before an update): "<name>.<ext>" with "<name>.compressed.mp4" (or "-2", "-3"…, the lowest first). A name that
 * two originals share (a.mov and a.mkv) is left unpaired.
 *
 * @param paths - The files found.
 */
export function compressedSiblings(paths: string[]): Array<{ original: string; copy: string }> {
  const copies = new Map<string, { path: string; n: number }>();
  const originals = new Map<string, string[]>();
  for (const p of paths) {
    const name = basename(p);
    const m = COMPRESSED.exec(name);
    if (m) {
      const key = join(dirname(p), m[1]!);
      const n = Number(m[2] ?? 1);
      if (!copies.has(key) || copies.get(key)!.n > n) copies.set(key, { path: p, n });
    } else if (fileKind(name) === "video") {
      const key = join(dirname(p), basename(name, extname(name)));
      originals.set(key, [...(originals.get(key) ?? []), p]);
    }
  }
  const out: Array<{ original: string; copy: string }> = [];
  for (const [key, c] of copies) {
    const o = originals.get(key);
    if (o?.length === 1) out.push({ original: o[0]!, copy: c.path });
  }
  return out;
}

/** Where an original video stands after it was made smaller (for the page's rows and its "all originals" button). */
export interface CompressedOriginal {
  /** The original's id (the same one the scan gives it). */
  id: string;
  /** The original is no longer there (moved to the bin). */
  gone: boolean;
  /** Its copy is there, whole and checked: the original may go to the bin with the others. */
  ready: boolean;
  /** The original's size now (0 when gone). */
  bytes: number;
}

/** The person's folders as walked elsewhere (kesherd): every file counted, those the cards can use listed. */
export interface StorageListing {
  folders: Array<{ name: string; bytes: number }>;
  kinds: Record<FileKind, number>;
  files: Found[];
  partial: boolean;
}

/** A scan of the person's folders with what it remembered, as the child process answers it (JSON-able). */
export interface StorageWalk {
  result: StorageScan;
  /** The listed files' paths, by id. */
  files: Array<[string, string]>;
  /** Compressed copies found beside their originals, and each pair's paths by the original's id. */
  found: Array<{ original: StorageFile; result: StorageFile }>;
  pairs: Array<[string, { original: string; copy: string; checked: boolean }]>;
}

/** A file found by the walk. */
export type Found = { path: string; bytes: number; mtime: number; folder: string; inProject?: true };

/** A drives scan as the child process answers it (JSON-able). */
export interface DriveWalkResult {
  result: DriveScan[];
  /** The listed files' paths, by id. */
  files: Array<[string, string]>;
}

/** Keeps the files of the last scan and the programs of the last list, by id. */
export class Storage {
  private files = new Map<string, string>();
  /**
   * Originals of videos KesherAI made smaller, by the original's id, with their copy. Kept across scans (a new scan
   * lists only the biggest files, so it may leave these out), so "Original to the bin" keeps working.
   */
  private compressed = new Map<string, { original: string; copy: string; checked: boolean }>();
  /** Pairs the last scan found on disk (copies from an earlier session), for the compressions list. */
  private found: Array<{ original: StorageFile; result: StorageFile }> = [];
  private apps = new Map<string, { app: InstalledApp; uninstall: { file: string; args: string[] } }>();
  private scanning: Promise<StorageScan> | undefined;
  /** Files listed by {@link Storage.add} while a scan runs: the scan's answer does not forget them. */
  private added: Map<string, string> | undefined;
  last: StorageScan | undefined;
  /** Files of the last drives scan, by id (kept apart: a new scan of the person's folders does not forget them). */
  private driveFiles = new Map<string, string>();
  private drivesAbort: AbortController | undefined;
  /** The last drives scan. */
  lastDrives: DriveScan[] | undefined;

  /** @param home - The home folder (a test gives its own). */
  constructor(private home = homedir()) {}

  private short(path: string): string {
    return path.startsWith(this.home) ? `~${path.slice(this.home.length)}` : path;
  }

  private remember(path: string, bytes: number, mtime: number, inProject?: boolean, into = this.files): StorageFile {
    const id = createHash("sha1").update(path).digest("hex").slice(0, 16);
    into.set(id, path);
    return { id, name: basename(path), folder: this.short(dirname(path)), bytes, kind: fileKind(path), mtime, ...(inProject ? { inProject: true as const } : {}) };
  }

  /**
   * Walks the person's folders (at most 600,000 entries or 45 s, then partial), in a child process (heavy-jobs.ts): the
   * walk and the duplicates' hashing stalled the server's event loop. It does not wait behind the queued background
   * jobs, and runs at the normal priority: the person is waiting for it.
   */
  scan(walker?: () => Promise<StorageListing | undefined>): Promise<StorageScan> {
    this.scanning ??= this.scanApart(walker).finally(() => {
      this.scanning = undefined;
      this.added = undefined;
    });
    return this.scanning;
  }

  private async scanApart(walker?: () => Promise<StorageListing | undefined>): Promise<StorageScan> {
    this.added = new Map();
    const listing = await walker?.();
    const walk = await runHeavy({ kind: "storage", home: this.home, ...(listing ? { listing } : {}) }, { now: true });
    this.files = new Map([...walk.files, ...this.added]);
    this.found = walk.found;
    // A pair known from before keeps its "checked".
    for (const [id, pair] of walk.pairs) if (!this.compressed.has(id)) this.compressed.set(id, pair);
    this.last = walk.result;
    return walk.result;
  }

  /**
   * The scan itself, in this process: what the child of {@link Storage.scan} runs, on a new Storage.
   *
   * @param listing - The walk, when it was done already; then only the cards are built.
   */
  async scanHere(listing?: StorageListing): Promise<StorageWalk> {
    const started = Date.now();
    const folders = listing ? [] : await userFolders(this.home);
    const all: Found[] = listing?.files ?? [];
    let seen = 0;
    let partial = false;
    const totals = new Map<string, number>();
    // Folders are read side by side (32 at a time, one queue for all the person's folders, so a huge Desktop does
    // not leave Documents unread) and files are measured in parallel. Build and cache folders of tools are skipped:
    // they are not the person's files and hold most of the entries.
    // Whether a folder is inside a project is carried down the walk (one answer per folder, no extra reads).
    const queue: Array<{ dir: string; folder: string; inProject: boolean }> = folders.map((f) => ({ dir: f.path, folder: f.name, inProject: false }));
    const deadline = started + 45_000;
    const worker = async () => {
      while (queue.length) {
        if (seen > 600_000 || Date.now() > deadline) {
          partial = true;
          return;
        }
        // Take from the front: breadth first, every folder gets its turn.
        const { dir, folder, inProject: parentInProject } = queue.shift()!;
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        seen += entries.length;
        const files: string[] = [];
        const names = new Set(entries.map((e) => e.name));
        const project = (names.has("Assets") && names.has("ProjectSettings")) || entries.some((e) => e.isFile() && /\.uproject$/i.test(e.name));
        const inProject = parentInProject || PROJECT_DIRS.has(basename(dir)) || isProjectRoot(names);
        for (const e of entries) {
          if (e.name.startsWith(".") || SKIP_DIRS.has(e.name) || (project && ENGINE_DIRS.has(e.name))) continue;
          const p = join(dir, e.name);
          if (e.isDirectory()) queue.push({ dir: p, folder, inProject });
          else if (e.isFile()) files.push(p);
        }
        const stats = await Promise.all(files.map((p) => stat(p).then((st) => ({ p, st }), () => undefined)));
        for (const s of stats) {
          if (!s) continue;
          totals.set(folder, (totals.get(folder) ?? 0) + s.st.size);
          all.push({ path: s.p, bytes: s.st.size, mtime: s.st.mtimeMs, folder, ...(inProject ? { inProject: true as const } : {}) });
        }
      }
    };
    // Workers that find the queue empty for a moment wait for others still adding to it.
    let active = 0;
    await Promise.all(
      Array.from({ length: 32 }, async () => {
        for (;;) {
          if (!queue.length) {
            if (active === 0 || partial) return;
            await new Promise((r) => setTimeout(r, 5));
            continue;
          }
          active++;
          try {
            await worker();
          } finally {
            active--;
          }
        }
      }),
    );
    const kinds: Record<FileKind, number> = listing?.kinds ?? { video: 0, image: 0, audio: 0, document: 0, archive: 0, other: 0 };
    if (!listing) for (const f of all) kinds[fileKind(f.path)] += f.bytes;
    const bySize = [...all].sort((a, b) => b.bytes - a.bytes);
    const top = Object.fromEntries((Object.keys(kinds) as FileKind[]).map((k) => [k, bySize.filter((f) => fileKind(f.path) === k).slice(0, 150).map((f) => this.remember(f.path, f.bytes, f.mtime, f.inProject))])) as Record<FileKind, StorageFile[]>;
    const now = Date.now();
    // Videos already made smaller in an earlier session: paired again (to be checked before the bin), not offered again.
    const siblings = compressedSiblings(all.map((f) => f.path));
    const done = new Set(siblings.map((p) => p.original));
    const byPath = new Map(all.map((f) => [f.path, f]));
    this.found = siblings.map((p) => {
      const o = byPath.get(p.original)!;
      const c = byPath.get(p.copy)!;
      const original = this.remember(o.path, o.bytes, o.mtime, o.inProject);
      if (!this.compressed.has(original.id)) this.compressed.set(original.id, { original: p.original, copy: p.copy, checked: false });
      return { original, result: this.remember(c.path, c.bytes, c.mtime, c.inProject) };
    });
    const card = (id: StorageCard["id"], list: typeof all): StorageCard => {
      const files = list.slice(0, 200).map((f) => this.remember(f.path, f.bytes, f.mtime, f.inProject));
      return { id, files, bytes: files.reduce((n, f) => n + f.bytes, 0) };
    };
    const cards: StorageCard[] = [
      card("large", bySize.filter((f) => f.bytes >= 500 * MB)),
      card("old-downloads", bySize.filter((f) => f.folder === "Downloads" && now - f.mtime > 90 * DAY && !INSTALLER.test(f.path))),
      card("installers", bySize.filter((f) => f.folder === "Downloads" && INSTALLER.test(f.path) && now - f.mtime > 7 * DAY)),
      card("screenshots", bySize.filter((f) => fileKind(f.path) === "image" && SCREENSHOT.test(f.path) && now - f.mtime > 60 * DAY)),
      card("compress-videos", bySize.filter((f) => fileKind(f.path) === "video" && f.bytes >= 300 * MB && !/\.compressed[.-]/i.test(f.path) && !done.has(f.path))),
      card("duplicates", await this.duplicates(bySize, started)),
    ].filter((c) => c.files.length > 0);
    const result: StorageScan = { at: new Date().toISOString(), kinds, folders: listing?.folders ?? folders.map((f) => ({ name: f.name, bytes: totals.get(f.name) ?? 0 })), top, cards, partial: listing?.partial ?? partial };
    return { result, files: [...this.files], found: this.found, pairs: [...this.compressed] };
  }

  /**
   * Scans drives other than the system's, side by side (each its own disk), within each walk's budget. The files
   * listed are remembered by id, so the page's existing "to the bin" (with its question) works for them too. A new
   * call cancels the one running.
   *
   * @param drives - The drives to scan (from listDrives, matched by the route; never a path from the page).
   * @param o.kesherDirs - KesherAI's folders (models, heavy data), for its leftovers' cards.
   * @param o.allRoots - Every drive's root, so a drive mounted inside another is walked once.
   *
   * It runs in a child process (heavy-jobs.ts), at once and at the normal priority, like {@link Storage.scan}: hundreds
   * of thousands of file callbacks kept the server's event loop busy for the whole walk.
   *
   * @param walker - Walks the drives elsewhere (kesherd); then only the cards are built, here. It answers undefined
   *   when this computer must walk them itself.
   */
  async scanDrives(drives: LocalDrive[], o: { kesherDirs?: string[]; allRoots?: string[] } = {}, walker?: (signal: AbortSignal) => Promise<DriveWalk[] | undefined>): Promise<DriveScan[]> {
    this.drivesAbort?.abort();
    const ac = new AbortController();
    this.drivesAbort = ac;
    const walked = await walker?.(ac.signal);
    // The kept files are few, so the cards are built without a child process.
    const build = walked ? this.scanDrivesHere(drives, o, ac.signal, walked) : runHeavy({ kind: "drives", home: this.home, drives, ...o }, { now: true, signal: ac.signal });
    const walk = await build.catch((e: unknown) => {
      if (this.drivesAbort === ac) this.drivesAbort = undefined; // nothing runs any more
      throw e;
    });
    // A newer scan took over: its files are the ones kept.
    if (this.drivesAbort !== ac) return walk.result;
    this.drivesAbort = undefined;
    this.driveFiles = new Map(walk.files);
    this.lastDrives = walk.result;
    return walk.result;
  }

  /**
   * The drives scan itself, in this process (the child process of {@link Storage.scanDrives} runs it).
   *
   * @param signal - Cancels the walks (what was found so far is returned, `partial`).
   * @param walks - The walks, one per drive, when they were done already; then only the cards are built.
   */
  async scanDrivesHere(drives: LocalDrive[], o: { kesherDirs?: string[]; allRoots?: string[] } = {}, signal?: AbortSignal, walks?: DriveWalk[]): Promise<DriveWalkResult> {
    const files = new Map<string, string>();
    const now = Date.now();
    const result = await Promise.all(
      drives.map(async (d, i): Promise<DriveScan> => {
        const walk = walks?.[i] ?? await walkDrive(d.root, { ...(signal ? { signal } : {}), otherRoots: (o.allRoots ?? []).filter((r) => r !== d.root), kesherDirs: o.kesherDirs ?? [] });
        const bySize = walk.files.sort((a, b) => b.bytes - a.bytes);
        const pick = (list: typeof bySize) => list.slice(0, 200).map((f) => this.remember(f.path, f.bytes, f.mtime, f.protect, files));
        const card = (id: StorageCard["id"], list: typeof bySize): StorageCard => {
          const picked = pick(list);
          return { id, files: picked, bytes: picked.reduce((n, f) => n + f.bytes, 0) };
        };
        const tagged = (t: DriveFileTag) => bySize.filter((f) => f.tag === t);
        const cards = [
          card("large", bySize.filter((f) => f.bytes >= 500 * MB)),
          card("temp", tagged("temp")),
          card("caches", tagged("caches")),
          card("old-downloads", tagged("old-downloads")),
          card("installers", tagged("installers")),
          card("kesher-leftovers", tagged("kesher-leftovers")),
          card("kesher-models", tagged("kesher-models")),
          card("screenshots", bySize.filter((f) => fileKind(f.path) === "image" && SCREENSHOT.test(f.path) && now - f.mtime > 60 * DAY && !f.protect)),
          card("compress-videos", bySize.filter((f) => fileKind(f.path) === "video" && f.bytes >= 300 * MB && !/\.compressed[.-]/i.test(f.path) && !f.protect)),
        ].filter((c) => c.files.length > 0);
        const folders = [...walk.folders].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes).slice(0, 15);
        return { id: d.id, ...(d.label ? { label: d.label } : {}), kind: d.kind, totalBytes: d.totalBytes, freeBytes: d.freeBytes, folders, top: pick(bySize.slice(0, 100)), cards, partial: walk.partial, ...(signal?.aborted ? { cancelled: true as const } : {}) };
      }),
    );
    return { result, files: [...files] };
  }

  /** Stops a drives scan that is running (it returns what it found so far). */
  cancelDrives(): boolean {
    const running = !!this.drivesAbort;
    this.drivesAbort?.abort();
    return running;
  }

  /**
   * Extra copies (the oldest of each group is kept and not listed); files of 1 MB and more. A file inside a
   * project is never listed: when a group has one, it is the copy kept, and only copies outside projects are extra.
   */
  private async duplicates(bySize: Found[], started: number) {
    const groups = new Map<number, typeof bySize>();
    for (const f of bySize) if (f.bytes >= MB) groups.set(f.bytes, [...(groups.get(f.bytes) ?? []), f]);
    const extra: typeof bySize = [];
    for (const list of [...groups.values()].filter((g) => g.length > 1).slice(0, 300)) {
      if (Date.now() - started > 60_000) break;
      const quick = new Map<string, typeof bySize>();
      for (const f of list) {
        const h = await sameHash(f.path, f.bytes, false).catch(() => "");
        if (h) quick.set(h, [...(quick.get(h) ?? []), f]);
      }
      for (const same of quick.values()) {
        if (same.length < 2) continue;
        // Small enough to read whole (under 200 MB): confirm the copies are the same.
        const confirmed = same[0]!.bytes < 200 * MB ? await this.confirmSame(same) : same;
        if (confirmed.length < 2) continue;
        const loose = confirmed.filter((f) => !f.inProject);
        const keep = loose.length === confirmed.length ? confirmed.reduce((a, b) => (a.mtime <= b.mtime ? a : b)) : undefined;
        extra.push(...loose.filter((f) => f !== keep));
      }
    }
    return extra.sort((a, b) => b.bytes - a.bytes);
  }

  private async confirmSame<T extends { path: string; bytes: number }>(files: T[]): Promise<T[]> {
    const byHash = new Map<string, T[]>();
    for (const f of files) {
      const h = await sameHash(f.path, f.bytes, true).catch(() => "");
      if (h) byHash.set(h, [...(byHash.get(h) ?? []), f]);
    }
    return [...byHash.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  }

  /** Lists one more file (a compressed copy just made), so the page can act on it. */
  async add(path: string): Promise<StorageFile | undefined> {
    const st = await stat(path).catch(() => undefined);
    if (!st?.isFile()) return undefined;
    const file = this.remember(path, st.size, st.mtimeMs);
    this.added?.set(file.id, path);
    return file;
  }

  /**
   * Lists a video KesherAI just made smaller and its copy, and keeps the pair (across scans) so the original can go
   * to the bin later. Undefined when either file is not there.
   *
   * @param original - The original video's path (one this scan listed).
   * @param copy - The compressed copy KesherAI wrote.
   * @param checked - The copy was opened and has the original's length (it plays).
   */
  async addCompressed(original: string, copy: string, checked: boolean): Promise<{ original: StorageFile; result: StorageFile } | undefined> {
    const o = await this.add(original);
    const r = await this.add(copy);
    if (!o || !r) return undefined;
    this.compressed.set(o.id, { original, copy, checked });
    return { original: o, result: r };
  }

  /**
   * Where each compressed video's original stands: gone, or there and ready to go to the bin with the others (its
   * copy is there, whole, and was checked to play).
   *
   * @param ids - The originals' ids; all known ones when left out.
   */
  async compressedOriginals(ids?: string[]): Promise<CompressedOriginal[]> {
    const list = ids ?? [...this.compressed.keys()];
    return Promise.all(
      list.map(async (id) => {
        const pair = this.compressed.get(id);
        const o = pair && (await stat(pair.original).catch(() => undefined));
        if (!pair || !o?.isFile()) return { id, gone: !!pair, ready: false, bytes: 0 };
        const c = await stat(pair.copy).catch(() => undefined);
        return { id, gone: false, ready: pair.checked && !!c?.isFile() && copyLooksWhole(o.size, c.size), bytes: o.size };
      }),
    );
  }

  /**
   * The compressed pairs the last scan found on disk, with whether each still needs its copy checked to play.
   */
  foundCompressed(): Array<{ original: StorageFile; result: StorageFile; checked: boolean; originalPath: string; copyPath: string }> {
    return this.found.flatMap((f) => {
      const pair = this.compressed.get(f.original.id);
      return pair ? [{ ...f, checked: pair.checked, originalPath: pair.original, copyPath: pair.copy }] : [];
    });
  }

  /**
   * Marks a compressed video's copy as checked to play (its original may then go to the bin with the others).
   *
   * @param id - The original's id.
   */
  markChecked(id: string): void {
    const pair = this.compressed.get(id);
    if (pair) pair.checked = true;
  }

  /** The path of a file from the last scan or a compressed video's original (undefined when it is neither). */
  pathOf(id: string): string | undefined {
    return this.files.get(id) ?? this.driveFiles.get(id) ?? this.compressed.get(id)?.original;
  }

  /**
   * Moves chosen files to the Recycle Bin / Trash.
   *
   * @param trash - Moves one path to the bin (Electron's shell.trashItem in the app).
   */
  async remove(ids: string[], trash: (path: string) => Promise<void>): Promise<{ done: string[]; failed: Array<{ id: string; error: string }>; freed: number }> {
    const done: string[] = [];
    const failed: Array<{ id: string; error: string }> = [];
    let freed = 0;
    for (const id of ids.slice(0, 2000)) {
      const path = this.pathOf(id);
      if (!path) {
        failed.push({ id, error: "Not in the last scan; scan again." });
        continue;
      }
      try {
        const st = await stat(path);
        await trash(path);
        freed += st.size;
        done.push(id);
        this.files.delete(id);
        this.driveFiles.delete(id);
      } catch (err) {
        failed.push({ id, error: (err as Error).message });
      }
    }
    if (this.last) {
      const gone = new Set(done);
      for (const k of Object.keys(this.last.top) as FileKind[]) this.last.top[k] = this.last.top[k].filter((f) => !gone.has(f.id));
      this.last.cards = this.last.cards.map((c) => ({ ...c, files: c.files.filter((f) => !gone.has(f.id)) })).map((c) => ({ ...c, bytes: c.files.reduce((n, f) => n + f.bytes, 0) })).filter((c) => c.files.length);
    }
    if (this.lastDrives) {
      const gone = new Set(done);
      const keep = (list: StorageFile[]) => list.filter((f) => !gone.has(f.id));
      this.lastDrives = this.lastDrives.map((d) => ({ ...d, top: keep(d.top), cards: d.cards.map((c) => ({ ...c, files: keep(c.files) })).map((c) => ({ ...c, bytes: c.files.reduce((n, f) => n + f.bytes, 0) })).filter((c) => c.files.length) }));
    }
    return { done, failed, freed };
  }

  /**
   * Moves to the bin every compressed video's original whose copy is ready (there, whole and checked); the others
   * stay.
   *
   * @param trash - Moves one path to the bin.
   */
  async removeOriginals(trash: (path: string) => Promise<void>): Promise<{ done: string[]; failed: Array<{ id: string; error: string }>; freed: number }> {
    const ready = (await this.compressedOriginals()).filter((o) => o.ready).map((o) => o.id);
    return this.remove(ready, trash);
  }

  /** Every program on the computer, biggest first. */
  async listApps(): Promise<InstalledApp[]> {
    this.apps.clear();
    const add = (app: Omit<InstalledApp, "id">, uninstall?: { file: string; args: string[] }) => {
      const id = createHash("sha1").update(`${app.source}:${app.name}:${app.installed ?? ""}`).digest("hex").slice(0, 16);
      if (this.apps.has(id)) return;
      const full = { ...app, id, canUninstall: !!uninstall };
      this.apps.set(id, { app: full, uninstall: uninstall ?? { file: "", args: [] } });
    };
    if (platform() === "win32") {
      const ps = "$k='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 -and -not $_.ParentKeyName } | Select-Object DisplayName,Publisher,EstimatedSize,InstallDate,UninstallString,InstallLocation,DisplayIcon | ConvertTo-Json -Compress";
      const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], 30_000);
      let rows: Array<{ DisplayName: string; Publisher?: string; EstimatedSize?: number; InstallDate?: string; UninstallString?: string; InstallLocation?: string; DisplayIcon?: string }> = [];
      try {
        const j = JSON.parse(r.out || "[]") as unknown;
        rows = (Array.isArray(j) ? j : [j]) as typeof rows;
      } catch {
        /* none */
      }
      for (const a of rows) {
        const u = String(a.UninstallString ?? "").trim();
        const date = /^(\d{4})(\d{2})(\d{2})$/.exec(String(a.InstallDate ?? ""));
        // The install folder when the program gives one, else where its icon or uninstaller is (MsiExec has none).
        const drive = driveOf(String(a.InstallLocation ?? "")) ?? driveOf(String(a.DisplayIcon ?? "")) ?? driveOf(u);
        add(
          { name: String(a.DisplayName).slice(0, 200), ...(a.Publisher ? { publisher: String(a.Publisher).slice(0, 120) } : {}), ...(a.EstimatedSize ? { bytes: Number(a.EstimatedSize) * 1024 } : {}), ...(date ? { installed: `${date[1]}-${date[2]}-${date[3]}` } : {}), ...(drive ? { drive } : {}), canUninstall: false, source: "windows" },
          u ? { file: "cmd.exe", args: ["/d", "/s", "/c", `start "" ${u}`] } : undefined,
        );
      }
    } else if (platform() === "linux") {
      const fp = await run("flatpak", ["list", "--app", "--columns=application,name,size,installation"]);
      for (const line of fp.out.split("\n").filter(Boolean)) {
        const [appId, name, size, where] = line.split("\t");
        if (!appId) continue;
        const bytes = parseSize(size ?? "");
        add({ name: name || appId, ...(bytes ? { bytes } : {}), canUninstall: false, source: "flatpak" }, { file: "flatpak", args: ["uninstall", "-y", ...(where === "user" ? ["--user"] : []), appId] });
      }
      const dp = await run("dpkg-query", ["-W", "-f", "${Package}\t${Installed-Size}\t${Priority}\n"]);
      for (const line of dp.out.split("\n").filter(Boolean)) {
        const [pkg, kb, prio] = line.split("\t");
        if (!pkg || prio === "required" || prio === "important") continue;
        // Removing a system package needs the administrator: listed, removed by the person (sudo apt remove).
        add({ name: pkg, ...(kb ? { bytes: Number(kb) * 1024 } : {}), canUninstall: false, source: "dpkg" });
      }
    }
    return [...this.apps.values()].map((a) => a.app).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  }

  /** Starts a program's own uninstaller (it asks the person itself). */
  async uninstall(id: string): Promise<void> {
    const a = this.apps.get(id);
    if (!a || !a.app.canUninstall) throw new Error("This program cannot be removed from here.");
    await new Promise<void>((done, fail) => {
      const p = spawn(a.uninstall.file, a.uninstall.args, { detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: a.uninstall.file === "cmd.exe" });
      p.once("error", fail);
      p.once("spawn", () => {
        p.unref();
        done();
      });
    });
  }
}

/** "1.2 GB" / "300 MB" (Flatpak's sizes) in bytes. */
export function parseSize(s: string): number {
  const m = /([\d.,]+)\s*([kKmMgGtT]?)B/.exec(s.replace(/\u00a0/g, " "));
  if (!m) return 0;
  const n = Number(m[1]!.replace(",", "."));
  return Math.round(n * 1024 ** ({ "": 0, k: 1, m: 2, g: 3, t: 4 }[m[2]!.toLowerCase()] ?? 0));
}

/**
 * Moves a file to the Recycle Bin / Trash: Electron's shell.trashItem in the app, else the system's own command.
 *
 * @param path - The file.
 */
export async function moveToTrash(path: string): Promise<void> {
  try {
    const name = "electron";
    // flake-scan-ok: a bare package name, not a file path
    const electron = (await import(name)) as unknown as { shell?: { trashItem?: (p: string) => Promise<void> } };
    if (electron.shell?.trashItem) return await electron.shell.trashItem(path);
  } catch {
    /* not in the app */
  }
  const r =
    platform() === "win32"
      ? await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($args[0],'OnlyErrorDialogs','SendToRecycleBin')", path])
      : platform() === "darwin"
        ? await run("osascript", ["-e", `tell application "Finder" to delete POSIX file ${JSON.stringify(path)}`])
        : await run("gio", ["trash", path]);
  if (r.code !== 0) throw new Error("It could not be moved to the bin.");
}
