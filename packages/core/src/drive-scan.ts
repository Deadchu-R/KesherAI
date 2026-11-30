/**
 * A light walk of one drive other than the system's (D:, E:, a second disk on macOS or Linux), for PC Health's
 * storage: its biggest folders and files, and the cleaning suggestions that apply there (old downloads, installers,
 * temporary files, program caches, videos that can be smaller, KesherAI's own leftovers).
 *
 * Kept light: at most `maxDepth` folders deep, a budget of entries and time, 16 folders read at once, and it stops
 * at once when cancelled (the result is then `partial`). It never follows links or junctions (a junction can point
 * back at C: or loop), never enters system folders (Windows, Program Files, WindowsApps, System Volume Information,
 * the Recycle Bin, or another drive mounted inside this one), and it only reads: nothing is deleted here.
 */
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, sep } from "node:path";

/** Folders at a Windows drive's top that belong to the system or to installed programs (deleting there breaks them). */
const WIN_ROOT_SYSTEM = new Set(["windows", "program files", "program files (x86)", "programdata", "windowsapps", "wpsystem", "recovery", "perflogs", "boot", "msocache", "config.msi", "intel", "amd", "nvidia", "drivers", "users", "documents and settings", "xboxgames"]);
/** Files at a Windows drive's top that the system keeps in use. */
const WIN_ROOT_FILES = new Set(["pagefile.sys", "hiberfil.sys", "swapfile.sys", "dumpstack.log", "dumpstack.log.tmp", "bootmgr", "bootnxt"]);
/** Folders at the top of a macOS or Linux volume that belong to the system. */
const UNIX_ROOT_SYSTEM = new Set(["lost+found", "proc", "sys", "dev", "run", "boot", "efi", "usr", "bin", "sbin", "lib", "lib32", "lib64", "libx32", "etc", "var", "opt", "snap", "srv", "tmp", "System", "Library", "private", "Applications", "Volumes", "cores", "Users", "home", "root"]);
/** Folders skipped at any depth: Windows' own on every drive, and tools' build output (not the person's files). */
const ANY_DEPTH_SKIP = new Set(["system volume information", "windowsapps", "wpsystem", "node_modules", "__pycache__", "site-packages", "venv", ".venv"]);
/** Game libraries: their files are listed but protected (never in "Select all"); deleting one file breaks the game. */
const GAME_LIBRARY = new Set(["steamapps", "epic games", "gog games", "xboxgames", "riot games", "ea games", "ubisoft game launcher"]);
/** Folders whose files are rebuildable caches. */
const CACHE_DIRS = new Set(["shadercache", "dxcache", "glcache", "gpucache", "code cache", "d3dscache", "cache"]);
/** Temporary-file folders. */
const TEMP_DIRS = new Set(["temp", "tmp", "$temp"]);
/** Downloads folders (also the Hebrew name). */
const DOWNLOAD_DIRS = new Set(["downloads", "download", "הורדות"]);
/** Unfinished downloads KesherAI (and browsers) leave behind. */
const UNFINISHED = /\.(part|partial|crdownload|download|tmp)$/i;
/** Model files. */
const MODEL = /\.(gguf|safetensors|ckpt|pth|bin|onnx)$/i;

/** One entry the walk met, as the skip rules see it. */
export interface WalkEntry {
  name: string;
  /** 0 for the drive's top folder. */
  depth: number;
  isDir: boolean;
  /** A symbolic link or (on Windows) a junction. */
  isLink: boolean;
}

/**
 * Whether the drive walk leaves an entry out: links and junctions always; system folders and files at the drive's
 * top; hidden and `$` names ($Recycle.Bin, $WINDOWS.~BT); Windows' own folders and tools' build folders anywhere.
 *
 * @param e - The entry.
 * @param platform - The system (names are compared without case on Windows).
 */
export function skipInDriveWalk(e: WalkEntry, platform: NodeJS.Platform = process.platform): boolean {
  if (e.isLink) return true;
  if (e.name.startsWith(".") || e.name.startsWith("$")) return true;
  const lower = e.name.toLowerCase();
  if (e.isDir && ANY_DEPTH_SKIP.has(lower)) return true;
  if (e.depth !== 0) return false;
  if (platform === "win32") return e.isDir ? WIN_ROOT_SYSTEM.has(lower) : WIN_ROOT_FILES.has(lower);
  return e.isDir && UNIX_ROOT_SYSTEM.has(e.name);
}

/** Which cleaning suggestion a file belongs to on a drive (besides "large" and "compress-videos", by size and kind). */
export type DriveFileTag = "temp" | "caches" | "old-downloads" | "installers" | "kesher-leftovers" | "kesher-models";

/** A file the walk found. */
export interface DriveFound {
  path: string;
  bytes: number;
  mtime: number;
  /** The drive's top folder it is in ("" for files at the top). */
  top: string;
  /** Inside a game library or a project: listed, never picked by "Select all". */
  protect?: true;
  tag?: DriveFileTag;
}

/** What one drive's walk found. */
export interface DriveWalk {
  files: DriveFound[];
  /** The top folders' totals (and "" for files at the top). */
  folders: Map<string, number>;
  partial: boolean;
}

const DAY = 86_400_000;
const INSTALLER = /\.(exe|msi|iso|dmg|pkg|deb|rpm|appimage|apk|zip|rar|7z)$/i;

/**
 * The suggestion a file belongs to, from its folders (lower-case names from the drive's top down) and age.
 * KesherAI's folders come first: unfinished downloads older than two days, then models untouched for 90 days.
 *
 * @param dirs - The folder names between the drive's top and the file, lower-case.
 * @param name - The file's name.
 * @param ageMs - How long since it changed.
 * @param inKesher - Whether it is inside one of KesherAI's folders on this drive.
 */
export function driveFileTag(dirs: string[], name: string, ageMs: number, inKesher: boolean): DriveFileTag | undefined {
  if (inKesher) {
    if (UNFINISHED.test(name) && ageMs > 2 * DAY) return "kesher-leftovers";
    if (MODEL.test(name) && ageMs > 90 * DAY) return "kesher-models";
    return undefined;
  }
  if (dirs.some((d) => TEMP_DIRS.has(d)) && ageMs > DAY) return "temp";
  if (dirs.some((d) => CACHE_DIRS.has(d))) return "caches";
  if (dirs.some((d) => DOWNLOAD_DIRS.has(d))) {
    if (INSTALLER.test(name)) return ageMs > 7 * DAY ? "installers" : undefined;
    return ageMs > 90 * DAY ? "old-downloads" : undefined;
  }
  return undefined;
}

/** Whether a folder is the root of a project (an Unreal/Unity/Godot/code project); its files are protected. */
function projectRoot(entries: Dirent[]): boolean {
  const names = new Set(entries.map((e) => e.name));
  if (names.has("project.godot") || names.has("package.json") || names.has(".git") || (names.has("Assets") && names.has("ProjectSettings"))) return true;
  return entries.some((e) => /\.(uproject|sln)$/i.test(e.name));
}

/**
 * Walks one drive within its budget.
 *
 * @param root - The drive's top folder ("D:\\", "/mnt/data").
 * @param o.platform - The system.
 * @param o.signal - Cancels the walk (what was found so far is returned, `partial`).
 * @param o.maxDepth - How many folders deep (default 8).
 * @param o.maxEntries - Entries read at most (default 300,000).
 * @param o.budgetMs - Time at most (default 20 s).
 * @param o.otherRoots - Other drives mounted inside this one (not entered: they get their own walk).
 * @param o.kesherDirs - KesherAI's folders on this drive (models, the heavy-data folder).
 */
export async function walkDrive(
  root: string,
  o: { platform?: NodeJS.Platform; signal?: AbortSignal; maxDepth?: number; maxEntries?: number; budgetMs?: number; otherRoots?: string[]; kesherDirs?: string[] } = {},
): Promise<DriveWalk> {
  const platform = o.platform ?? process.platform;
  const maxDepth = o.maxDepth ?? 8;
  const maxEntries = o.maxEntries ?? 300_000;
  const deadline = Date.now() + (o.budgetMs ?? 20_000);
  const fold = (p: string) => (platform === "win32" ? p.toLowerCase() : p);
  const others = new Set((o.otherRoots ?? []).map((r) => fold(r.replace(/[\\/]+$/, ""))));
  const kesher = (o.kesherDirs ?? []).map((d) => fold(d.replace(/[\\/]+$/, "")) + sep);
  const now = Date.now();
  const files: DriveFound[] = [];
  const folders = new Map<string, number>();
  let seen = 0;
  let partial = false;
  type Job = { dir: string; depth: number; dirs: string[]; project: boolean; lib: boolean };
  const queue: Job[] = [{ dir: root, depth: 0, dirs: [], project: false, lib: false }];
  const stop = () => {
    if (o.signal?.aborted || seen > maxEntries || Date.now() > deadline) partial = true;
    return partial;
  };
  const work = async (job: Job) => {
    const entries = await readdir(job.dir, { withFileTypes: true }).catch(() => [] as Dirent[]);
    seen += entries.length;
    const project = job.project || projectRoot(entries);
    const stats: Array<Promise<void>> = [];
    for (const e of entries) {
      const isDir = e.isDirectory();
      if (skipInDriveWalk({ name: e.name, depth: job.depth, isDir, isLink: e.isSymbolicLink() }, platform)) continue;
      const p = join(job.dir, e.name);
      if (isDir) {
        if (job.depth + 1 >= maxDepth || others.has(fold(p))) continue;
        const lower = e.name.toLowerCase();
        queue.push({ dir: p, depth: job.depth + 1, dirs: [...job.dirs, lower], project, lib: job.lib || GAME_LIBRARY.has(lower) });
      } else if (e.isFile()) {
        stats.push(
          stat(p).then(
            (st) => {
              // The top folder's own name (with its case), from the path below the drive's top.
              const topName = job.depth === 0 ? "" : (p.slice(root.length).split(/[\\/]/).filter(Boolean)[0] ?? "");
              folders.set(topName, (folders.get(topName) ?? 0) + st.size);
              const inKesher = kesher.some((k) => fold(p).startsWith(k));
              const tag = driveFileTag(job.dirs, e.name, now - st.mtimeMs, inKesher);
              // A game library is protected, but its shader cache is a cache like any other; a project stays whole.
              const protect = project || (job.lib && tag !== "caches") || tag === "kesher-models";
              files.push({ path: p, bytes: st.size, mtime: st.mtimeMs, top: topName, ...(protect ? { protect: true as const } : {}), ...(tag ? { tag } : {}) });
            },
            () => undefined,
          ),
        );
      }
    }
    await Promise.all(stats);
  };
  // 16 folders at a time, breadth first, so every top folder gets its turn before the budget ends.
  let active = 0;
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (;;) {
        if (stop()) return;
        const job = queue.shift();
        if (!job) {
          if (active === 0) return;
          await new Promise((r) => setTimeout(r, 5));
          continue;
        }
        active++;
        try {
          await work(job);
        } finally {
          active--;
        }
      }
    }),
  );
  return { files, folders, partial };
}
