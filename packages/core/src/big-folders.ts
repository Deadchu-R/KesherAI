/**
 * "What's big on C": the largest folders in the places that fill a system drive without the user noticing (the home
 * folder, AppData\Local, AppData\Roaming, ProgramData and the temp folder on Windows; the home folder, its cache and
 * the temp folder elsewhere), two levels deep, with a time limit. Added after drive C on the PC filled to 0 bytes
 * (2026-12) and Windows only said "Other: 189 GB".
 *
 * Only reads: sizes and names, never contents. Links and junctions are not followed (Windows' "Application Data"
 * junctions would loop). The result is a small tree (the largest few at each level) and a "growing fast" list made
 * by comparing two scans.
 */
import { lstat, readdir } from "node:fs/promises";
import { homedir, platform as osPlatform, tmpdir } from "node:os";
import { join, win32 } from "node:path";
import type { AskJson } from "./tool-router.js";
import type { DiskEnv } from "./disk-rules.js";
import { classifyFolder, type AiFolderLabel } from "./ai-classifier.js";

/** One folder in the scan, with its largest sub-folders. */
export interface BigFolder {
  /** The folder's name (for a root: its label, such as "AppData\\Local"). */
  name: string;
  bytes: number;
  /** The walk stopped at its time or entry limit, so the size is at least this. */
  partial?: boolean;
  /** The largest sub-folders, largest first (to the depth limit). */
  children?: BigFolder[];
  /**
   * AI-generated owner label and safety tier for an unrecognized folder. Added after the scan by
   * {@link labelBigFolders}; absent when no classification was requested or when the folder matched a known rule.
   * Only anonymized metadata (path pattern, extension shares, age shares) was sent to the model.
   */
  aiLabel?: AiFolderLabel;
}

/** One whole scan. */
export interface BigFoldersScan {
  at: string;
  /** How long it took. */
  ms: number;
  roots: BigFolder[];
}

/** A folder that grew a lot between two scans. */
export interface Growth {
  /** Root label and sub-folders, joined with "\\" (Windows) or "/". */
  path: string;
  grewBytes: number;
  nowBytes: number;
  /** Hours between the two scans. */
  hours: number;
}

/** Where a running scan is: places finished, places in all, and the one being counted now. */
export interface ScanProgress {
  done: number;
  total: number;
  label: string;
}

/** A place to scan. */
export interface ScanRoot {
  label: string;
  path: string;
  /** Sub-folder names (first level) left out because they are scanned as their own root. */
  skip?: string[];
}

/**
 * The places to scan on this computer.
 *
 * @param plat - The platform (tests give their own).
 * @param env - The environment (for %LOCALAPPDATA%, %APPDATA%, %ProgramData%).
 * @param home - The home folder.
 * @param temp - The temp folder.
 */
export function scanRoots(plat = osPlatform(), env: NodeJS.ProcessEnv = process.env, home = homedir(), temp = tmpdir()): ScanRoot[] {
  if (plat === "win32") {
    const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    const roaming = env.APPDATA ?? join(home, "AppData", "Roaming");
    return [
      { label: "Temp", path: temp },
      // Temp is usually inside AppData\Local: counted once, as its own root.
      { label: "AppData\\Local", path: local, skip: ["Temp"] },
      { label: "AppData\\Roaming", path: roaming },
      { label: "ProgramData", path: env.ProgramData ?? env.PROGRAMDATA ?? "C:\\ProgramData" },
      { label: "Home", path: home, skip: ["AppData"] },
    ];
  }
  return [
    { label: "Temp", path: temp },
    { label: "~/.cache", path: join(home, ".cache") },
    { label: "Home", path: home, skip: [".cache"] },
  ];
}

/**
 * The "whole drive" places (Windows): every top-level folder of the system drive (Windows, Program Files, Program Files
 * (x86), $Recycle.Bin…) as its own place, and the other users' folders under Users. ProgramData and the current user's
 * home are left out because {@link scanRoots} counts them in more detail.
 *
 * @param drive - The drive root (default `%SystemDrive%\\`).
 * @param home - The current user's home folder.
 * @param plat - The platform; elsewhere the answer is empty.
 */
export async function wholeDriveRoots(drive = `${process.env.SystemDrive ?? "C:"}\\`, home = homedir(), plat = osPlatform()): Promise<ScanRoot[]> {
  if (plat !== "win32") return [];
  const entries = await readdir(drive, { withFileTypes: true }).catch(() => []);
  const out: ScanRoot[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue;
    const n = e.name.toLowerCase();
    if (n === "programdata") continue;
    if (n === "users") out.push({ label: "Users (others)", path: join(drive, e.name), skip: [win32.basename(home), "Default", "Default User", "All Users"] });
    else out.push({ label: e.name, path: join(drive, e.name) });
  }
  return out;
}

/** A folder being counted (sizes add up into every folder above, to the depth limit). */
interface Node {
  name: string;
  bytes: number;
  kids: Map<string, Node>;
}

/**
 * Sizes one place, keeping folders down to `maxDepth` (files deeper count into their folder at that depth).
 *
 * @param root - The place.
 * @param o.maxDepth - Levels of sub-folders kept (default 2).
 * @param o.maxMs - Time limit (default 4 min); past it the sizes are `partial`.
 * @param o.maxEntries - Entry limit (default 400 000).
 * @param o.top - How many sub-folders are kept per level (default 15).
 * @returns The folder tree.
 */
export async function scanFolder(root: ScanRoot, o: { maxDepth?: number; maxMs?: number; maxEntries?: number; top?: number } = {}): Promise<BigFolder> {
  const maxDepth = o.maxDepth ?? 2;
  const deadline = Date.now() + (o.maxMs ?? 240_000);
  const maxEntries = o.maxEntries ?? 400_000;
  const top: Node = { name: root.label, bytes: 0, kids: new Map() };
  const skip = new Set((root.skip ?? []).map((s) => s.toLowerCase()));
  const stack: Array<{ dir: string; chain: Node[] }> = [{ dir: root.path, chain: [top] }];
  let seen = 0;
  let partial = false;
  while (stack.length) {
    if (seen >= maxEntries || Date.now() > deadline) {
      partial = true;
      break;
    }
    const { dir, chain } = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue; // no permission, or gone
    }
    for (const e of entries) {
      seen++;
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (chain.length === 1 && skip.has(e.name.toLowerCase())) continue;
        if (chain.length <= maxDepth) {
          const parent = chain[chain.length - 1]!;
          const node: Node = { name: e.name, bytes: 0, kids: new Map() };
          parent.kids.set(e.name, node);
          stack.push({ dir: p, chain: [...chain, node] });
        } else stack.push({ dir: p, chain });
      } else if (e.isFile()) {
        const size = await lstat(p).then((s) => s.size, () => 0);
        for (const n of chain) n.bytes += size;
      }
    }
  }
  return { ...toTree(top, o.top ?? 15), ...(partial ? { partial: true } : {}) };
}

/** The counted tree as the answer: the `top` largest at each level, empty folders left out. */
function toTree(n: Node, top: number): BigFolder {
  const kids = [...n.kids.values()].filter((k) => k.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, top).map((k) => toTree(k, top));
  return { name: n.name, bytes: n.bytes, ...(kids.length ? { children: kids } : {}) };
}

/**
 * Scans every place, one after another (gentle on the disk), within a total time limit.
 *
 * @param roots - The places ({@link scanRoots}).
 * @param o.maxMs - The total time limit (default 4 min); each place gets an equal share of what is left.
 * @param o.onProgress - Called before each place starts: how many are done, how many there are, and the place's label.
 */
export async function scanBigFolders(
  roots: ScanRoot[] = scanRoots(),
  o: { maxMs?: number; maxDepth?: number; onProgress?: (p: ScanProgress) => void } = {},
): Promise<BigFoldersScan> {
  const started = Date.now();
  const total = o.maxMs ?? 240_000;
  const out: BigFolder[] = [];
  for (let i = 0; i < roots.length; i++) {
    o.onProgress?.({ done: i, total: roots.length, label: roots[i]!.label });
    const left = Math.max(1000, total - (Date.now() - started));
    out.push(await scanFolder(roots[i]!, { maxMs: left / (roots.length - i), ...(o.maxDepth ? { maxDepth: o.maxDepth } : {}) }));
  }
  return { at: new Date(started).toISOString(), ms: Date.now() - started, roots: out.sort((a, b) => b.bytes - a.bytes) };
}

/**
 * Every folder of a scan by its path (root label, then names). Folders under a root whose walk was cut off (`partial`)
 * are left out: the walk is depth-first, so any of their sizes may be missing part of its files.
 */
function flatten(roots: BigFolder[], sep: string): Map<string, BigFolder> {
  const map = new Map<string, BigFolder>();
  const walk = (f: BigFolder, path: string) => {
    map.set(path, f);
    for (const k of f.children ?? []) walk(k, `${path}${sep}${k.name}`);
  };
  for (const r of roots) if (!r.partial) walk(r, r.name);
  return map;
}

/**
 * The folders that grew the most between two scans: at least `minBytes`, largest growth first. A folder is left out
 * when one of its own sub-folders accounts for most (80 %) of its growth, so the line names the real place. A folder
 * is compared only when both scans counted it completely: a place cut off by the time limit (`partial`) in either scan
 * gives no growth line, since the difference would only be how far each scan got.
 *
 * @param prev - The earlier scan.
 * @param cur - The later scan.
 * @param minBytes - The least growth worth telling (default 1 GB).
 * @param sep - Path separator for the answer.
 */
export function growingFast(prev: BigFoldersScan | undefined, cur: BigFoldersScan, minBytes = 1024 ** 3, sep = "\\", limit = 5): Growth[] {
  if (!prev) return [];
  const hours = Math.max(0.01, (Date.parse(cur.at) - Date.parse(prev.at)) / 3_600_000);
  const before = flatten(prev.roots, sep);
  const now = flatten(cur.roots, sep);
  const grew = new Map<string, number>();
  for (const [path, f] of now) {
    const old = before.get(path);
    if (old) grew.set(path, f.bytes - old.bytes);
  }
  const out: Growth[] = [];
  for (const [path, d] of grew) {
    if (d < minBytes) continue;
    const kids = now.get(path)?.children ?? [];
    if (kids.some((k) => (grew.get(`${path}${sep}${k.name}`) ?? 0) >= d * 0.8)) continue;
    out.push({ path, grewBytes: d, nowBytes: now.get(path)!.bytes, hours: Math.round(hours * 10) / 10 });
  }
  return out.sort((a, b) => b.grewBytes - a.grewBytes).slice(0, limit);
}

/**
 * Where the phone's "drive almost full" alert opens: PC Health scrolled to the drive map (the treemap of the disk
 * manager). Must stay a plain `#/word/word` path, the only shape the phone app opens from a notification.
 */
export const DISK_ALERT_PATH = "#/health/disk";

/** Below this much free space on the system drive the phone is told (once per half a day while it lasts). */
export const LOW_DISK_BYTES = 30 * 1024 ** 3;

/**
 * Whether to send the "drive almost full" note now.
 *
 * @param freeBytes - Free space on the system drive.
 * @param lastToldAt - When it was last told (ms), if ever.
 * @param now - The time now.
 * @returns True when the drive is low and it was not told in the last 12 hours.
 */
export function shouldWarnLowDisk(freeBytes: number, lastToldAt: number | undefined, now = Date.now()): boolean {
  return freeBytes < LOW_DISK_BYTES && (lastToldAt === undefined || now - lastToldAt > 12 * 3_600_000);
}

/**
 * Labels unrecognized large folders with an AI-generated owner and safety tier, sending only anonymized metadata to
 * the model. Walks the tree depth-first and classifies each folder whose bytes are at least `minBytes`; folders that
 * already have a known rule (passed via `isKnown`) are skipped. The scan itself is unchanged — this runs after it.
 *
 * @param roots - The scan result's roots (mutated in place: `aiLabel` is set on classified folders).
 * @param ask - The model's JSON call (from tool-router.ts).
 * @param e - The places of this computer (for anonymizing paths).
 * @param lang - Language of the `reason` field (`he` or `en`).
 * @param signal - Stops any in-flight model call.
 * @param o.minBytes - Least size worth classifying (default 100 MB).
 * @param o.isKnown - Whether a folder path already matches a known rule (skip classification when true).
 * @param o.maxMsPerFolder - Time limit per folder profile (default 5 s).
 */
export async function labelBigFolders(
  roots: BigFolder[],
  ask: AskJson,
  e: Pick<DiskEnv, "home" | "plat">,
  lang: "he" | "en",
  signal: AbortSignal,
  o: { minBytes?: number; isKnown?: (path: string) => boolean; maxMsPerFolder?: number } = {},
): Promise<void> {
  const minBytes = o.minBytes ?? 100 * 1024 * 1024;
  const maxMs = o.maxMsPerFolder ?? 5_000;
  const sep = e.plat === "win32" ? "\\" : "/";
  const walk = async (f: BigFolder, path: string) => {
    if (f.bytes >= minBytes && !o.isKnown?.(path)) {
      try {
        f.aiLabel = await classifyFolder(path, ask, e, lang, signal, { maxMs });
      } catch {
        // Model unavailable or aborted: leave aiLabel absent, the folder still shows its size.
      }
    }
    for (const k of f.children ?? []) await walk(k, `${path}${sep}${k.name}`);
  };
  for (const r of roots) await walk(r, r.name);
}
