/**
 * The folders KesherAI saved files into, with a status, so a cleanup need not scan the drive to find them
 * (`folders.json` in the data folder). It only says where to look and how big a folder was: it never allows a
 * deletion, which keeps its own checks (guard paths, links, running programs, live git status). A missing, damaged
 * or stale entry means: measure and check as without it.
 */
import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { bytesOf } from "./disk-walk.js";
import { isRecord, readJsonOr, writeJsonAtomic } from "./safe-json.js";
import { comparablePath } from "./worktree-safety.js";

/** What may be done with a folder, as far as its writer knows. */
export type FolderStatus = "in use" | "rebuildable" | "temporary" | "keep";

/** What made a folder. */
export type FolderKind = "task-folder" | "build-output";

/** One folder KesherAI knows about. */
export interface FolderEntry {
  path: string;
  kind: FolderKind;
  creator: string;
  task?: string;
  branch?: string;
  /** When the status was last set (ms). */
  time: number;
  status: FolderStatus;
  /** Bytes at the last measurement. */
  size?: number;
  /** When that measurement began (ms). */
  measuredAt?: number;
  /** The folder's file id then: another folder under the same name is not trusted. */
  ino?: number;
}

/** What a writer says about a folder it made. */
export type FolderInfo = Pick<FolderEntry, "kind" | "creator" | "task" | "branch">;

/** A size older than this is measured again. */
export const SIZE_FRESH_MS = 24 * 3_600_000;

const isEntry = (v: unknown): v is FolderEntry => isRecord(v) && typeof v.path === "string" && typeof v.status === "string" && typeof v.time === "number";
const isFile = (v: unknown): v is { folders: unknown[] } => isRecord(v) && Array.isArray(v.folders);
const key = (path: string) => comparablePath(resolve(path), process.platform !== "linux");

/** `folders.json`. Its writes never fail the caller: a lost entry only means measuring again. */
export class FolderRegistry {
  private readonly file: string;
  private tail: Promise<unknown> = Promise.resolve();

  /**
   * @param dataRoot - Where folders.json is kept.
   * @param now - The clock (ms).
   * @param measureBytes - Counts a folder's bytes.
   */
  constructor(
    dataRoot: string,
    private readonly now: () => number = Date.now,
    private readonly measureBytes: (path: string) => Promise<number> = bytesOf,
  ) {
    this.file = join(dataRoot, "folders.json");
  }

  /** The entries; none when the file is missing or damaged. */
  async list(): Promise<FolderEntry[]> {
    return (await readJsonOr(this.file, { folders: [] }, isFile)).folders.filter(isEntry);
  }

  /** One change at a time, written atomically. `change` returns undefined when nothing changed. */
  private update(change: (all: FolderEntry[]) => FolderEntry[] | undefined): Promise<void> {
    const next = this.tail.then(async () => {
      const after = change(await this.list());
      // A data folder that is gone is not made again.
      if (after && (await stat(dirname(this.file)).catch(() => undefined))) await writeJsonAtomic(this.file, { folders: after });
    });
    this.tail = next.catch((e: Error) => console.warn(`[folders] not saved: ${e.message}`));
    return this.tail as Promise<void>;
  }

  /** A folder was made, or taken into use again: its old size no longer counts. */
  created(path: string, info: FolderInfo): Promise<void> {
    return this.update((all) => [...all.filter((e) => key(e.path) !== key(path)), { ...info, path: resolve(path), time: this.now(), status: "in use" }]);
  }

  /**
   * Work in a folder ended: sets its status, then measures it once (in disk-walk.ts's threads). Callers on a main
   * path do not wait for it.
   *
   * @param info - Used when the folder has no entry yet.
   */
  async ended(path: string, status: FolderStatus, info: FolderInfo = { kind: "task-folder", creator: "kesher" }): Promise<void> {
    const time = this.now();
    await this.update((all) => {
      const old = all.find((e) => key(e.path) === key(path));
      return [...all.filter((e) => e !== old), { ...info, ...old, path: resolve(path), time, status }];
    });
    const before = await stat(path).catch(() => undefined);
    if (!before) return this.removed(path);
    const measuredAt = this.now();
    const size = await this.measureBytes(path).catch(() => undefined);
    if (size === undefined) return;
    await this.update((all) => {
      // Taken into use or removed while it was measured: the number is dropped.
      const e = all.find((x) => key(x.path) === key(path) && x.time === time);
      if (!e) return undefined;
      Object.assign(e, { size, measuredAt, ino: before.ino });
      return all;
    });
  }

  /** A build wrote `path`: it can be made again. */
  built(path: string, info: Omit<FolderInfo, "kind">): Promise<void> {
    const full: FolderInfo = { ...info, kind: "build-output" };
    return this.created(path, full).then(() => this.ended(path, "rebuildable", full));
  }

  /** A branch was merged: its folders hold nothing that is only there. */
  merged(branch: string): Promise<void> {
    return this.update((all) => {
      const hit = all.filter((e) => e.branch === branch && e.status !== "in use");
      for (const e of hit) e.status = "rebuildable";
      return hit.length ? all : undefined;
    });
  }

  /** A folder was removed: forgets it and what was inside it. */
  removed(path: string): Promise<void> {
    const gone = key(path);
    return this.update((all) => {
      const left = all.filter((e) => key(e.path) !== gone && !key(e.path).startsWith(`${gone}/`));
      return left.length === all.length ? undefined : left;
    });
  }

  /**
   * The last measured size, only while it can be believed: not in use, measured lately, the same folder, nothing
   * added or removed at its top since. Undefined means: measure.
   */
  async sizeOf(path: string): Promise<number | undefined> {
    const e = (await this.list()).find((x) => key(x.path) === key(path));
    if (!e || e.status === "in use" || typeof e.size !== "number" || typeof e.measuredAt !== "number") return undefined;
    if (this.now() - e.measuredAt > SIZE_FRESH_MS) return undefined;
    const st = await stat(path).catch(() => undefined);
    return st && st.ino === e.ino && st.mtimeMs <= e.measuredAt ? e.size : undefined;
  }
}

let registry: FolderRegistry | undefined;

/** Sets the data folder the writers record into; undefined records nothing. */
export function setFolderRegistry(dataRoot: string | undefined): void {
  registry = dataRoot ? new FolderRegistry(dataRoot) : undefined;
}

/** The registry, once the server set it. */
export function folderRegistry(): FolderRegistry | undefined {
  return registry;
}
