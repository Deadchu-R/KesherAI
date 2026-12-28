/**
 * The bulky data drive: where KesherAI keeps what is big and disposable (work temp, coding checkpoints, download
 * cache, installers, logs and archives), so it does not fill the Windows drive (2026-12: drive C filled up with temp
 * leftovers and checkpoints). Small config and state stay in the data folder (`~/.kesher`).
 *
 * The drive is the "Bulky data drive" setting (`config.dataDrive`): `auto` (Windows: the non-system fixed drive with
 * the most free space, when it has more than 100 GB free; otherwise the system drive), `system`, or one drive's id
 * ("E:"). On the system drive, and on other systems with `auto`, the folder is `KesherAI-data` inside the data folder.
 *
 * Existing models are never moved, and neither are the user's projects; only {@link moveBulkyData} moves what KesherAI
 * itself made (checkpoints, caches), copying first (resumable) and removing the old copy at the next start.
 */
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDrives, type LocalDrive } from "./drives.js";
import { writeFileSafe } from "./replace-file.js";

const GB = 1024 ** 3;
/** The folder KesherAI makes on the chosen drive. */
export const DATA_FOLDER = "KesherAI-data";
/** An automatic pick needs more free space than this on the drive. */
export const MIN_FREE_FOR_AUTO = 100 * GB;

/** The setting's values: `auto`, `system`, or a drive id ("E:", "/mnt/data"). */
export type DataDriveSetting = string;

/** What {@link pickDataDrive} decided. */
export interface DataDrivePick {
  /** The drive, or undefined when none could be told (the folder then lives in the data folder). */
  drive?: LocalDrive;
  /** Why: the person chose it, the automatic rule chose it, or the system drive is the fallback. */
  why: "setting" | "auto" | "system" | "none";
}

/**
 * Picks the bulky data drive. Only fixed drives count (never a USB disk or a network share).
 *
 * @param drives - The listed drives.
 * @param setting - `auto`, `system` or a drive id.
 * @param platform - The system (tests give their own); the automatic pick is for Windows only.
 */
export function pickDataDrive(drives: LocalDrive[], setting: DataDriveSetting = "auto", platform: NodeJS.Platform = process.platform): DataDrivePick {
  const fixed = drives.filter((d) => d.kind === "fixed" && d.totalBytes > 0);
  const system = fixed.find((d) => d.system);
  if (setting === "system") return system ? { drive: system, why: "setting" } : { why: "none" };
  if (setting !== "auto") {
    const chosen = fixed.find((d) => d.id.toLowerCase() === setting.toLowerCase());
    if (chosen) return { drive: chosen, why: "setting" };
  }
  if (setting === "auto" && platform === "win32") {
    const best = fixed.filter((d) => !d.system && d.freeBytes > MIN_FREE_FOR_AUTO).sort((a, b) => b.freeBytes - a.freeBytes)[0];
    if (best) return { drive: best, why: "auto" };
  }
  return system ? { drive: system, why: "system" } : { why: "none" };
}

/** The folders under the data folder on the chosen drive. */
export interface DataLayout {
  /** `<drive>\KesherAI-data` (or `<data folder>/KesherAI-data` on the system drive). */
  root: string;
  /** Work temp: every agent, task and worker gets TMP/TEMP/TMPDIR here. */
  tmp: string;
  checkpoints: string;
  /** Download cache (partial files and caches that can be fetched again). */
  downloads: string;
  /** New model downloads' cache (existing models stay where they are). */
  models: string;
  /** Update installers. */
  installers: string;
  /** Logs and archives. */
  logs: string;
  /** The drive's id, when known. */
  driveId?: string;
  /** The data folder is on the system drive (or the drive is unknown): nothing is moved out of the system drive. */
  onSystemDrive: boolean;
}

/**
 * The layout under a root folder.
 *
 * @param root - The `KesherAI-data` folder.
 * @param driveId - The drive's id.
 * @param onSystemDrive - Whether that is the system drive.
 */
export function layoutFor(root: string, driveId: string | undefined, onSystemDrive: boolean): DataLayout {
  return { root, tmp: join(root, "tmp"), checkpoints: join(root, "checkpoints"), downloads: join(root, "downloads"), models: join(root, "models-cache"), installers: join(root, "installers"), logs: join(root, "logs"), ...(driveId ? { driveId } : {}), onSystemDrive };
}

/**
 * Where the data folder goes for a pick.
 *
 * @param pick - From {@link pickDataDrive}.
 * @param appRoot - The data folder (`~/.kesher`).
 */
export function resolveLayout(pick: DataDrivePick, appRoot: string): DataLayout {
  if (pick.drive && !pick.drive.system) return layoutFor(join(pick.drive.root, DATA_FOLDER), pick.drive.id, false);
  return layoutFor(join(appRoot, DATA_FOLDER), pick.drive?.id, true);
}

let current: DataLayout | undefined;
let systemTmp = tmpdir();

/** The layout chosen at start (undefined before {@link initDataLayout}). */
export function dataLayout(): DataLayout | undefined {
  return current;
}

/** The system's own temp folder as it was before KesherAI moved its temp (the janitor cleans old leftovers there too). */
export function systemTempDir(): string {
  return systemTmp;
}

/**
 * Chooses the drive, makes the folders and, when the folder is on another drive than the system's, points TMP, TEMP
 * and TMPDIR at its `tmp` so every agent, test run and worker KesherAI starts works there. Never throws: when the
 * folders cannot be made, nothing changes.
 *
 * @param appRoot - The data folder (`~/.kesher`).
 * @param setting - The "Bulky data drive" setting.
 * @param drives - The listed drives (default: the computer's).
 * @param env - The environment to change (tests give their own).
 */
export async function initDataLayout(appRoot: string, setting: DataDriveSetting, drives?: LocalDrive[], env: NodeJS.ProcessEnv = process.env): Promise<DataLayout> {
  const list = drives ?? (await listDrives().catch(() => []));
  const layout = resolveLayout(pickDataDrive(list, setting), appRoot);
  current = layout;
  if (layout.onSystemDrive || env.KESHER_NO_DATA_DRIVE) return layout;
  try {
    await mkdir(layout.tmp, { recursive: true });
    if (env === process.env) systemTmp = tmpdir();
    for (const k of ["TMPDIR", "TEMP", "TMP"]) env[k] = layout.tmp;
  } catch {
    // the drive is not writable: keep the system's temp
    current = { ...layout, onSystemDrive: true };
  }
  return current;
}

/** What to start a child with: the environment plus the data temp (for spawns that build their own environment). */
export function tmpEnv(): Record<string, string> {
  return current && !current.onSystemDrive ? { TMPDIR: current.tmp, TEMP: current.tmp, TMP: current.tmp } : {};
}

/** The old bulky folders in the data folder that {@link moveBulkyData} moves (models and projects are never in it). */
export const MOVABLE = ["checkpoints", "cache", "downloads", "archive"] as const;
const MARKER = "data-drive-moved.json";

/** Which folders were moved already (copied; the old copy goes at the next start). */
function movedList(appRoot: string): string[] {
  try {
    const j = JSON.parse(readFileSync(join(appRoot, MARKER), "utf8")) as { moved?: unknown };
    return Array.isArray(j.moved) ? j.moved.filter((x): x is string => typeof x === "string" && (MOVABLE as readonly string[]).includes(x)) : [];
  } catch {
    return [];
  }
}

/**
 * Where the coding checkpoints live: the old folder while it has content that was not moved (nothing is lost when the
 * setting changes), else the data drive's.
 *
 * @param layout - The layout.
 * @param appRoot - The data folder.
 * @param moved - Folders {@link movedList} found moved.
 */
export function checkpointsDirFor(layout: DataLayout, appRoot: string, moved: string[] = []): string {
  const legacy = join(appRoot, "checkpoints");
  if (layout.onSystemDrive) return legacy;
  if (moved.includes("checkpoints")) return layout.checkpoints;
  try {
    return readdirSync(legacy).length ? legacy : layout.checkpoints;
  } catch {
    return layout.checkpoints;
  }
}

/**
 * The checkpoints folder for this start (reads the moved marker).
 *
 * @param appRoot - The data folder.
 */
export function resolveCheckpointsDir(appRoot: string): string {
  return current ? checkpointsDirFor(current, appRoot, movedList(appRoot)) : join(appRoot, "checkpoints");
}

/** Bytes in a folder tree (links are not followed); a cut-off walk counts what it saw. */
export async function treeBytes(path: string, cap = 100_000): Promise<number> {
  let bytes = 0;
  let seen = 0;
  const stack = [path];
  while (stack.length && seen < cap) {
    const dir = stack.pop()!;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      seen++;
      const full = join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) bytes += (await stat(full).catch(() => undefined))?.size ?? 0;
    }
  }
  return bytes;
}

/** What {@link moveBulkyData} would move. */
export interface MovePlan {
  folders: string[];
  bytes: number;
}

/**
 * The old bulky folders still in the data folder (not yet moved), and their size.
 *
 * @param appRoot - The data folder.
 */
export async function planMove(appRoot: string): Promise<MovePlan> {
  const folders = movableFolders(appRoot);
  let bytes = 0;
  for (const f of folders) bytes += await treeBytes(join(appRoot, f));
  return { folders, bytes };
}

/**
 * The names of the old bulky folders still in the data folder (not yet moved).
 *
 * @param appRoot - The data folder.
 */
export function movableFolders(appRoot: string): string[] {
  const moved = movedList(appRoot);
  return MOVABLE.filter((f) => !moved.includes(f) && existsSync(join(appRoot, f)));
}

/** Copies a tree; a file that is already there with the same size is skipped, so an interrupted move continues. */
async function copyTree(from: string, to: string, onBytes: (n: number) => void): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const e of await readdir(from, { withFileTypes: true })) {
    const a = join(from, e.name);
    const b = join(to, e.name);
    if (e.isDirectory()) await copyTree(a, b, onBytes);
    else if (e.isFile()) {
      const size = (await stat(a)).size;
      if ((await stat(b).catch(() => undefined))?.size !== size) await copyFile(a, b);
      onBytes(size);
    }
  }
}

/**
 * The one-time "move existing bulky data": copies the old checkpoints and caches to the data drive, then notes them
 * as moved. The old copies are removed by {@link finishMoves} at the next start (the running store still uses them).
 * Never moves models or projects. Resumable: run it again after an interruption.
 *
 * @param appRoot - The data folder.
 * @param layout - Where to move to (not the system drive).
 * @param onProgress - Called with the bytes copied so far.
 * @returns The folders moved.
 */
export async function moveBulkyData(appRoot: string, layout: DataLayout, onProgress: (done: number) => void = () => undefined): Promise<string[]> {
  if (layout.onSystemDrive) throw new Error("The data drive is the system drive: nothing to move.");
  const plan = await planMove(appRoot);
  let done = 0;
  const moved = movedList(appRoot);
  for (const f of plan.folders) {
    await copyTree(join(appRoot, f), join(layout.root, f), (n) => onProgress((done += n)));
    moved.push(f);
    await writeFileSafe(join(appRoot, MARKER), JSON.stringify({ moved }));
  }
  return plan.folders;
}

/**
 * At start: removes the old copies of what was moved (the new location is in use now). Returns the bytes freed.
 *
 * @param appRoot - The data folder.
 * @param layout - The layout of this start.
 */
export async function finishMoves(appRoot: string, layout: DataLayout): Promise<number> {
  if (layout.onSystemDrive) return 0;
  let freed = 0;
  for (const f of movedList(appRoot)) {
    const old = join(appRoot, f);
    if (!existsSync(old) || !existsSync(join(layout.root, f))) continue;
    freed += await treeBytes(old);
    await rm(old, { recursive: true, force: true }).catch(() => undefined);
  }
  return freed;
}
