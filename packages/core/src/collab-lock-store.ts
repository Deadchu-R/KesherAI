import { readFile } from "node:fs/promises";
import { LockBook, type Lock } from "./collab-locks.js";
import { writeJsonAtomic } from "./safe-json.js";

/**
 * The locks of every shared project (docs/COLLAB_PLAN.md step 3): one {@link LockBook} per project, kept in memory and
 * written to one small file after each change, so a restart of the PC keeps the locks that are still alive.
 * Locks only mean something on the main PC (the one authority); nothing here reaches the engine.
 */
export class LockStore {
  private readonly books = new Map<string, LockBook>();
  private queue: Promise<void> = Promise.resolve();

  /** @param file - The JSON file, or undefined for memory only (tests). */
  constructor(private readonly file?: string, private readonly now: () => number = Date.now) {}

  /** Reads the file once; a missing or damaged file means no locks. */
  async load(): Promise<void> {
    if (!this.file) return;
    try {
      const data = JSON.parse(await readFile(this.file, "utf8")) as { projects?: Record<string, unknown> };
      for (const [id, snap] of Object.entries(data.projects ?? {}).slice(0, 200)) {
        const book = new LockBook(this.now);
        if (book.restore(JSON.stringify(snap)) > 0) this.books.set(id, book);
      }
    } catch { /* no file yet, or unreadable: start empty */ }
  }

  /** The project's book (made on first use). The project id is a library id, never a path. */
  book(projectId: string): LockBook {
    let b = this.books.get(projectId);
    if (!b) this.books.set(projectId, (b = new LockBook(this.now)));
    return b;
  }

  /** Live locks of one project, oldest first. */
  list(projectId: string): Lock[] {
    return this.books.get(projectId)?.list() ?? [];
  }

  /** Drops every lock of one person in every project (a removed guest) and saves. */
  async releaseAll(owner: string): Promise<number> {
    let n = 0;
    for (const b of this.books.values()) n += b.releaseAll(owner).length;
    if (n > 0) await this.save();
    return n;
  }

  /** Drops every lock one device holds in every project and saves. */
  async releaseHolder(holder: string): Promise<number> {
    let n = 0;
    for (const b of this.books.values()) n += b.releaseHolder(holder).length;
    if (n > 0) await this.save();
    return n;
  }

  /** Writes the live locks; writes made while one is running follow it in order. */
  save(): Promise<void> {
    if (!this.file) return Promise.resolve();
    const file = this.file;
    this.queue = this.queue.then(async () => {
      const projects: Record<string, unknown> = {};
      for (const [id, b] of this.books) {
        const list = b.list();
        if (list.length > 0) projects[id] = JSON.parse(b.snapshot());
      }
      await writeJsonAtomic(file, { v: 1, projects });
    }).catch(() => undefined);
    return this.queue;
  }
}
