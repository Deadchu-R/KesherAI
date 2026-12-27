/**
 * Long work that runs in kesherd (design D5, docs/KESHERD.md): the app starts a run of a fixed kind and follows it by
 * its number. Anything it cannot use (kesherd off or not running, a busy table, a failed run, too long) is undefined,
 * and the caller does the work itself. Media work (it writes files or uses the card) that may be at work in kesherd is
 * an error instead.
 */
import { isAbsolute, join } from "node:path";
import { askKesherdFor } from "./kesherd-port.js";
import { KesherdUnsure, startKesherdRun } from "./kesherd-start.js";
import type { BigFoldersScan, ScanProgress, ScanRoot } from "./big-folders.js";
import type { DiskIndex, IndexProgress } from "./disk-index.js";
import type { DupeProgress, DupeResult } from "./disk-dupes.js";
import type { DriveFileTag, DriveWalk } from "./drive-scan.js";
import { computerFolders, type FoundModel, type ModelFolder } from "./model-scan.js";
import type { KesherServices } from "./services.js";
import type { FileKind, StorageListing } from "./storage.js";

type Services = Pick<KesherServices, "config" | "paths" | "kesherd">;

/** Each follow waits this long for the run's end, inside the request's 5 s limit. */
const WAIT_SECONDS = 4;
/** After about two minutes the app does the work itself. */
const MAX_FOLLOWS = 30;
/** A drive's index may take its own 15 minutes. */
const DISK_FOLLOWS = 240;
/** The kinds the app never does too while kesherd may be doing them; the others only read. */
const NEVER_TWICE = new Set(["media-prep", "media-export", "encoder-test", "encoder-bench"]);
/** Such a run is given up on after this many answers that cannot be read; a scan after one. */
const LOST = 3;

/** One answer of `/v1/runs`, or undefined. */
async function ask<T>(path: string, s: Services, body?: unknown): Promise<T | undefined> {
  const text = await askKesherdFor(path, s, undefined, body === undefined ? undefined : { method: "POST", body });
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

/** Where a run stands, as `GET /v1/runs` answers. */
interface RunAnswer {
  state?: unknown;
  folders?: unknown;
  bytes?: unknown;
  models?: unknown;
  index?: unknown;
  scan?: unknown;
  dupes?: unknown;
  step?: unknown;
  walk?: unknown;
  drives?: unknown;
  prep?: unknown;
  export?: unknown;
  encoders?: unknown;
  timing?: unknown;
}

/**
 * Starts a run and follows it to its end. A run given up on (too long, or an answer that cannot be read) is cancelled,
 * so kesherd does not go on with work the app is about to do itself. When `signal` aborts, the run is asked to end
 * early and answer what it found (`drive-walk`).
 *
 * @param s - The services.
 * @param body - The run's kind and arguments.
 * @param follows - How many times to ask before giving up.
 * @param progress - Called after each answer that is not the last.
 * @param signal - Ends the run early.
 * @returns The last answer of a done run, else undefined.
 * @throws KesherdUnsure for a kind of {@link NEVER_TWICE} that may be at work in kesherd.
 */
export async function runInKesherd(s: Services, body: { kind: string } & Record<string, unknown>, follows = MAX_FOLLOWS, progress?: (folders: number, bytes: number, step?: unknown) => void, signal?: AbortSignal): Promise<RunAnswer | undefined> {
  const once = NEVER_TWICE.has(body.kind);
  const run = await startKesherdRun(s, body);
  if (once && run === "busy") throw new KesherdUnsure("kesherd is busy with another media job. Try again when it ends.");
  if (once && run === "lost") throw new KesherdUnsure("kesherd did not say whether the media job started. Try again in a moment.");
  if (typeof run !== "number") return undefined;
  const early = () => void ask("/v1/runs/cancel", s, { run, partial: true });
  if (signal?.aborted) early();
  else signal?.addEventListener("abort", early, { once: true });
  try {
    let lost = 0;
    for (let i = 0; i < follows; i++) {
      const at = await ask<RunAnswer>(`/v1/runs?run=${run}&wait=${WAIT_SECONDS}`, s);
      if (at?.state === "done") return at;
      if (at?.state === "failed" || at?.state === "cancelled") return undefined;
      if (at?.state !== "running") {
        if (!once || ++lost >= LOST) break;
        continue;
      }
      lost = 0;
      if (typeof at.folders === "number" && typeof at.bytes === "number") progress?.(at.folders, at.bytes, at.step);
    }
    await ask("/v1/runs/cancel", s, { run });
    if (once) throw new KesherdUnsure("kesherd stopped answering during the media job. Try again in a moment.");
    return undefined;
  } finally {
    signal?.removeEventListener("abort", early);
  }
}

/**
 * {@link import("./model-scan.js").scanComputer}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param home - Home folder (for tests).
 * @param env - Environment (for tests).
 * @returns Folders that hold models, with what is in them; undefined when the app must scan itself.
 */
export async function scanComputerInKesherd(s: Services, home?: string, env?: NodeJS.ProcessEnv): Promise<Array<ModelFolder & { models: FoundModel[] }> | undefined> {
  if (s.config?.kesherd?.enabled !== true) return undefined;
  const folders = computerFolders(s.config.modelFolders, home, env);
  // Node's `join` tidies a path and Rust keeps it as written, so only tidy full paths go to kesherd.
  if (folders.some((f) => !isAbsolute(f.folder) || join(f.folder) !== f.folder)) return undefined;
  const at = await runInKesherd(s, { kind: "model-scan", folders });
  if (!at || !Array.isArray(at.models)) return undefined;
  const models = at.models as FoundModel[];
  return folders.map((f) => ({ ...f, models: models.filter((m) => m.folder === f.folder) })).filter((f) => f.models.length > 0);
}

/**
 * {@link import("./model-scan.js").scanFolder} of each given folder, run in kesherd: the models list's walk of the
 * person's own model folders.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param folders - The folders.
 * @returns Every folder's models, in the folders' order; undefined when the app must scan itself.
 */
export async function scanFoldersInKesherd(s: Services, folders: ModelFolder[]): Promise<FoundModel[] | undefined> {
  if (s.config?.kesherd?.enabled !== true || !folders.length || folders.some((f) => !tidy(f.folder))) return undefined;
  const at = await runInKesherd(s, { kind: "model-scan", folders: folders.map(({ folder, source }) => ({ folder, source })) });
  return Array.isArray(at?.models) ? (at.models as FoundModel[]) : undefined;
}

/**
 * {@link import("./disk-index.js").buildIndex}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param root - The drive root or folder, a tidy full path.
 * @param onProgress - Called after each answer that is not the last.
 * @returns The index; undefined when the app must scan itself.
 */
export async function buildIndexInKesherd(s: Services, root: string, onProgress?: (p: IndexProgress) => void): Promise<DiskIndex | undefined> {
  if (s.config?.kesherd?.enabled !== true || !isAbsolute(root) || join(root) !== root) return undefined;
  const at = new Date().toISOString();
  const answer = await runInKesherd(s, { kind: "disk-index", root }, DISK_FOLLOWS, (folders, bytes) => onProgress?.({ folders, bytes, startedAt: at }));
  const index = answer?.index as Omit<DiskIndex, "at"> | undefined;
  return index?.tree && index.root === root ? { at, ...index } : undefined;
}

/** A request's path: Node's `join` tidies one and Rust keeps it as written, so only tidy full paths go to kesherd. */
const tidy = (path: string) => isAbsolute(path) && join(path) === path;

/**
 * {@link import("./big-folders.js").scanBigFolders}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param roots - The places.
 * @param maxMs - The total time limit, at most 10 minutes.
 * @param onProgress - Called as places are done.
 * @returns The scan; undefined when the app must scan itself.
 */
export async function scanBigFoldersInKesherd(s: Services, roots: ScanRoot[], maxMs?: number, onProgress?: (p: ScanProgress) => void): Promise<BigFoldersScan | undefined> {
  if (s.config?.kesherd?.enabled !== true || !roots.every((r) => tidy(r.path))) return undefined;
  const at = new Date().toISOString();
  const answer = await runInKesherd(s, { kind: "big-folders", roots, ...(maxMs ? { maxMs } : {}) }, DISK_FOLLOWS, (done) => {
    const here = roots[done];
    if (here) onProgress?.({ done, total: roots.length, label: here.label });
  });
  const scan = answer?.scan as Omit<BigFoldersScan, "at"> | undefined;
  return Array.isArray(scan?.roots) ? { at, ...scan } : undefined;
}

/**
 * {@link import("./disk-dupes.js").findDuplicates}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param folders - At most 10 full paths the person chose.
 * @param onProgress - Called as it goes.
 * @returns The result; undefined when the app must search itself.
 */
export async function findDuplicatesInKesherd(s: Services, folders: string[], onProgress?: (p: DupeProgress) => void): Promise<DupeResult | undefined> {
  const roots = [...new Set(folders)];
  if (s.config?.kesherd?.enabled !== true || !roots.every(tidy)) return undefined;
  const at = new Date().toISOString();
  const answer = await runInKesherd(s, { kind: "dupes", folders: roots }, DISK_FOLLOWS, (done, total, step) => {
    if (step === "list" || step === "edges" || step === "hash") onProgress?.({ step, done, total });
  });
  const found = answer?.dupes as Omit<DupeResult, "at" | "folders"> | undefined;
  return Array.isArray(found?.groups) ? { at, folders: roots, ...found } : undefined;
}

/** What `storage-walk` answers: each file as `[path, bytes, mtime, folder's index, in a project]`. */
interface WalkAnswer {
  files: Array<[string, number, number, number, boolean]>;
  kinds: Record<FileKind, number>;
  folders: number[];
  partial: boolean;
}

/**
 * The walk of {@link import("./storage.js").Storage.scanHere}, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param folders - The person's own folders ({@link import("./storage.js").userFolders}).
 * @returns The listing; undefined when the app must walk itself.
 */
export async function walkStorageInKesherd(s: Services, folders: Array<{ name: string; path: string }>): Promise<StorageListing | undefined> {
  if (s.config?.kesherd?.enabled !== true || !folders.length || !folders.every((f) => tidy(f.path))) return undefined;
  const walk = (await runInKesherd(s, { kind: "storage-walk", folders }))?.walk as WalkAnswer | undefined;
  if (!Array.isArray(walk?.files)) return undefined;
  return {
    folders: folders.map((f, i) => ({ name: f.name, bytes: walk.folders[i] ?? 0 })),
    kinds: walk.kinds,
    files: walk.files.map(([path, bytes, mtime, i, inProject]) => ({ path, bytes, mtime, folder: folders[i]?.name ?? "", ...(inProject ? { inProject: true as const } : {}) })),
    partial: walk.partial,
  };
}

/** What `drive-walk` answers for one drive: each file as `[path, bytes, mtime, top folder, protect, tag]`. */
interface DriveAnswer {
  files: Array<[string, number, number, string, boolean, DriveFileTag | ""]>;
  folders: Array<[string, number]>;
  partial: boolean;
}

/**
 * {@link import("./drive-scan.js").walkDrive} of several drives side by side, run in kesherd.
 *
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param drives - Each drive's top folder, with the other drives' roots.
 * @param kesherDirs - KesherAI's folders, for its leftovers' cards.
 * @param signal - Ends the walks early: what was found so far is answered, `partial`.
 * @returns One walk per drive, holding only the files the cards can use; undefined when the app must walk itself.
 */
export async function walkDrivesInKesherd(s: Services, drives: Array<{ root: string; others: string[] }>, kesherDirs: string[], signal?: AbortSignal): Promise<DriveWalk[] | undefined> {
  if (s.config?.kesherd?.enabled !== true || !drives.length || !drives.every((d) => tidy(d.root)) || !kesherDirs.every((d) => isAbsolute(d))) return undefined;
  const walks = (await runInKesherd(s, { kind: "drive-walk", drives, kesherDirs }, MAX_FOLLOWS, undefined, signal))?.drives as DriveAnswer[] | undefined;
  if (!Array.isArray(walks) || walks.length !== drives.length) return undefined;
  return walks.map((w) => ({
    files: w.files.map(([path, bytes, mtime, top, protect, tag]) => ({ path, bytes, mtime, top, ...(protect ? { protect: true as const } : {}), ...(tag ? { tag } : {}) })),
    folders: new Map(w.folders),
    partial: w.partial,
  }));
}
