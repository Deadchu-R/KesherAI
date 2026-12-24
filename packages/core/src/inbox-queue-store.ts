/**
 * The task inbox's queue file (`task-inbox.json`) as one store (docs/KESHERD.md, "The task inbox"). Every write takes
 * `<file>.lock`, reads the file again and, when another writer changed it, puts those changes into the caller's copy
 * before writing (inbox-queue-merge.ts). Alone, it writes exactly the caller's copy.
 */
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { mergeQueue, type QueueMerge } from "./inbox-queue-merge.js";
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

/** One writer's view of the queue file. */
export class InboxQueueStore {
  /** The file's text as this writer last read or wrote it: what its copy was made from. */
  private seen: string | undefined;

  /** @param file - The queue file. */
  constructor(private readonly file: string) {}

  /**
   * @returns The file's text, for the first load.
   * @throws Error when it is not there or cannot be read; the next write then takes all of it as another writer's.
   */
  async read(): Promise<string> {
    const text = await readFile(this.file, "utf8");
    this.seen = text;
    return text;
  }

  /**
   * Saves the copy. A file that is there and cannot be read is not written over. A damaged one is copied aside first.
   * When both writers changed the same thing, or one removed a task, both sides are kept in `<file>.conflict-<time>`.
   *
   * @param live - The queue in memory; another writer's changes are put into it.
   * @returns What was taken from another writer, or undefined when the file was still this writer's.
   * @throws Error when the lock stays taken or the file cannot be read or written.
   */
  async write(live: object): Promise<QueueMerge | undefined> {
    await mkdir(dirname(this.file), { recursive: true });
    return withFileLock(this.file, async () => {
      const now = await readFile(this.file, "utf8").catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return undefined;
        throw e;
      });
      let merged: QueueMerge | undefined;
      if (now !== undefined && now !== this.seen) {
        if (!queueOf(now)) await copyFile(this.file, `${this.file}.damaged-${Date.now()}`);
        else {
          const base = () => queueOf(this.seen) ?? { tasks: [] };
          const mine = JSON.stringify(live);
          // Tried on a copy first: the copy of both sides is on disk before memory changes.
          if (mergeQueue(JSON.parse(mine) as object, base(), queueOf(now)!).lost) await writeDurable(`${this.file}.conflict-${Date.now()}`, `{"mine":${mine},"file":${now}}`);
          merged = mergeQueue(live, base(), queueOf(now)!);
          // Memory has their changes now: if the write below fails, they are not taken (and counted) twice.
          this.seen = now;
        }
      }
      // No indent: the file is read by code only, and the indent made it ~15% bigger to build and write (06.12).
      const body = JSON.stringify(live);
      await writeDurable(this.file, body);
      this.seen = body;
      return merged;
    });
  }
}
