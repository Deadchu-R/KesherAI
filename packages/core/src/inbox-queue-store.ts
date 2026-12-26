/**
 * The task inbox's queue file (`task-inbox.json`) as one store (docs/KESHERD.md, "The task inbox"). Every write takes
 * `<file>.lock`, reads the file again and, when another writer changed it, puts those changes into the caller's copy
 * before writing (inbox-queue-merge.ts). Alone, it writes exactly the caller's copy. A start of a task is decided there
 * too: between the merge and the write, under the one lock. All of that only while the file is shared (`kesherd.enabled`);
 * otherwise the app is its one writer and it is written as before, without the lock or a read (but the first write after
 * sharing is turned off still reads, so the other writer's last save is kept).
 */
import { statSync, type Stats } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { mergeQueue, type QueueMerge } from "./inbox-queue-merge.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import { withFileLock, writeDurable } from "./store-lock.js";

/** The file parsed, when it is a queue. */
function queueOf(text: string | undefined): object | undefined {
  try {
    const v = JSON.parse(text ?? "") as { tasks?: unknown } | null;
    return Array.isArray(v?.tasks) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** What tells one saved file from another without reading it. */
const stampOf = (s: Stats) => `${s.mtimeMs}:${s.size}:${s.ino}`;

/** One writer's view of the queue file. */
export class InboxQueueStore {
  /** The file's text as this writer last read or wrote it: what its copy was made from. */
  private seen: string | undefined;

  /** The file's time, size and number when it had that text, so {@link changed} need not read it. */
  private at: string | undefined;

  /** The file was shared at the last read or write: another writer may have saved since, so the next write still reads. */
  private wasShared = false;

  /** This writer is writing what it merged: the file on disk is changing, and by nobody else. */
  private writing = false;

  /**
   * @param file - The queue file.
   * @param shared - Whether another writer (kesherd) may write it now. Asked at each call, so the setting can change.
   */
  constructor(
    private readonly file: string,
    private readonly shared: () => boolean = () => true,
  ) {}

  /**
   * @returns The file's text, for the first load.
   * @throws Error when it is not there or cannot be read; the next write then takes all of it as another writer's.
   */
  async read(): Promise<string> {
    // Before the read: a save that lands in between is then seen as a change.
    this.at = await this.stamp();
    if (this.shared()) this.wasShared = true;
    const text = await readFile(this.file, "utf8");
    this.seen = text;
    return text;
  }

  /**
   * Answers at once (a stat, no read and no wait): a second press that comes while a task starts must find it as it
   * was before the check, not after whatever ran during a wait.
   *
   * @returns Whether another writer may have saved since this one last read or wrote the file; false while the file is
   *   not shared, and while this one writes (it holds the lock and has their changes already).
   */
  changed(): boolean {
    if (!this.shared() || this.writing) return false;
    let now: string | undefined;
    try {
      now = stampOf(statSync(this.file));
    } catch {
      now = undefined;
    }
    return now !== this.at;
  }

  /**
   * Takes another writer's changes into the copy, without writing the queue: for a decision about what to start.
   *
   * @param live - The queue in memory; another writer's changes are put into it.
   * @returns What was taken, or undefined when there was nothing to take (also a missing or damaged file).
   * @throws Error when the lock stays taken or the file cannot be read.
   */
  async refresh(live: object): Promise<QueueMerge | undefined> {
    if (!this.shared()) return undefined;
    this.wasShared = true;
    await mkdir(dirname(this.file), { recursive: true });
    return withFileLock(this.file, async () => {
      const at = await this.stamp();
      const now = await this.current();
      const merged = now !== undefined && now !== this.seen && queueOf(now) ? await this.take(live, now) : undefined;
      // A damaged file keeps counting as changed until a write has copied it aside.
      if (now === this.seen) this.at = at;
      return merged;
    });
  }

  /**
   * Saves the copy. A file that is there and cannot be read is not written over. A damaged one is copied aside first.
   * When both writers changed the same thing, or one removed a task, both sides are kept in `<file>.conflict-<time>`.
   *
   * @param live - The queue in memory; another writer's changes are put into it.
   * @param decide - Runs under the lock after those changes are in `live` and before it is written: what it changes is
   *   decided on the newest queue, and no other writer can decide on the same one.
   * @returns What was taken from another writer, or undefined when the file was still this writer's.
   * @throws Error when the lock stays taken or the file cannot be read or written.
   */
  async write(live: object, decide?: (merged: QueueMerge | undefined) => void): Promise<QueueMerge | undefined> {
    const shared = this.shared();
    // Just turned off: one more write under the lock, so what the other writer last saved is not written over.
    if (!shared && !this.wasShared) {
      decide?.(undefined);
      const body = JSON.stringify(live);
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = uniqueTmp(this.file);
      await writeFile(tmp, body);
      await replaceFile(tmp, this.file);
      this.seen = body;
      return undefined;
    }
    await mkdir(dirname(this.file), { recursive: true });
    return withFileLock(this.file, async () => {
      const now = await this.current();
      let merged: QueueMerge | undefined;
      if (now !== undefined && now !== this.seen) {
        if (!queueOf(now)) await copyFile(this.file, `${this.file}.damaged-${Date.now()}`);
        else merged = await this.take(live, now);
      }
      decide?.(merged);
      // No indent: the file is read by code only, and the indent made it ~15% bigger to build and write (06.12).
      const body = JSON.stringify(live);
      this.writing = true;
      try {
        await writeDurable(this.file, body);
        this.seen = body;
        this.at = await this.stamp();
      } finally {
        this.writing = false;
      }
      this.wasShared = shared;
      return merged;
    });
  }

  /** The file's time, size and number now; undefined when it is not there. */
  private stamp(): Promise<string | undefined> {
    return stat(this.file).then(stampOf, () => undefined);
  }

  /** The file's text now, or undefined when it is not there. */
  private current(): Promise<string | undefined> {
    return readFile(this.file, "utf8").catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
  }

  /** Puts `now` (a queue another writer saved) into `live`; only under the lock. */
  private async take(live: object, now: string): Promise<QueueMerge> {
    const base = () => queueOf(this.seen) ?? { tasks: [] };
    const mine = JSON.stringify(live);
    // Tried on a copy first: the copy of both sides is on disk before memory changes.
    if (mergeQueue(JSON.parse(mine) as object, base(), queueOf(now)!).lost) await writeDurable(`${this.file}.conflict-${Date.now()}`, `{"mine":${mine},"file":${now}}`);
    const merged = mergeQueue(live, base(), queueOf(now)!);
    // Memory has their changes now: if a write fails, they are not taken (and counted) twice.
    this.seen = now;
    return merged;
  }
}
