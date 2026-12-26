import { LockBook, type Lock, type TakeResult } from "./collab-locks.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedCommands } from "./owned-commands.js";
import { writeJsonAtomic } from "./safe-json.js";

/**
 * The locks of every shared project (docs/COLLAB_PLAN.md step 3): one {@link LockBook} per project, kept in one small
 * file, so a restart of the PC keeps the locks that are still alive. The file is the truth: each call reads it, and
 * each change is made under its lock, by kesherd when it is on (port/scene_locks.rs; change both sides together).
 * Locks only mean something on the main PC (the one authority); nothing here reaches the engine.
 */
export class LockStore {
  private readonly owned: OwnedCommands;

  /**
   * @param file - The JSON file.
   * @param now - The clock (ms).
   * @param kesherd - Whether and where kesherd runs.
   */
  constructor(
    file: string,
    private readonly now: () => number = Date.now,
    kesherd?: () => KesherdPortOptions | undefined,
  ) {
    this.owned = new OwnedCommands(file, "/store/locks", kesherd);
  }

  /** The books of the file; a missing or damaged one means no locks. */
  private async read(): Promise<Map<string, LockBook>> {
    const books = new Map<string, LockBook>();
    const text = await this.owned.text();
    try {
      const data = JSON.parse(text ?? "{}") as { projects?: Record<string, unknown> };
      for (const [id, snap] of Object.entries(data.projects ?? {}).slice(0, 200)) {
        const book = new LockBook(this.now);
        if (book.restore(JSON.stringify(snap)) > 0) books.set(id, book);
      }
    } catch { /* damaged: start empty */ }
    return books;
  }

  private async write(books: Map<string, LockBook>): Promise<void> {
    const projects: Record<string, unknown> = {};
    for (const [id, b] of books) if (b.list().length > 0) projects[id] = JSON.parse(b.snapshot());
    await writeJsonAtomic(this.owned.file, { v: 1, projects });
  }

  private static of(books: Map<string, LockBook>, projectId: string, now: () => number): LockBook {
    let b = books.get(projectId);
    if (!b) books.set(projectId, (b = new LockBook(now)));
    return b;
  }

  /**
   * A copy of the project's book as it is now, to look in (a change to it is not kept). The project id is a library
   * id, never a path.
   */
  async book(projectId: string): Promise<LockBook> {
    return LockStore.of(await this.read(), projectId, this.now);
  }

  /** Live locks of one project, oldest first. */
  async list(projectId: string): Promise<Lock[]> {
    return (await this.book(projectId)).list();
  }

  /** {@link LockBook.take} of the project's book, saved. */
  take(projectId: string, key: string, owner: string, ttlMs?: number, override = false, holder: string = owner): Promise<TakeResult> {
    return this.owned.one(async () => {
      const theirs = await this.owned.send({ op: "take", project: projectId, key, owner, holder, ttlMs: ttlMs ?? null, override });
      if (theirs) return theirs as TakeResult;
      return this.owned.locked(async () => {
        const books = await this.read();
        const result = LockStore.of(books, projectId, this.now).take(key, owner, ttlMs, override, holder);
        if (result.ok) await this.write(books);
        return result;
      });
    });
  }

  /** {@link LockBook.release} of the project's book, saved. */
  release(projectId: string, key: string, holder: string, override = false): Promise<boolean> {
    return this.owned.one(async () => {
      const theirs = await this.owned.send({ op: "release", project: projectId, key, holder, override });
      if (theirs) return theirs.released === true;
      return this.owned.locked(async () => {
        const books = await this.read();
        const released = LockStore.of(books, projectId, this.now).release(key, holder, override);
        if (released) await this.write(books);
        return released;
      });
    });
  }

  /** Drops every lock of one person in every project (a removed guest), and says how many. */
  releaseAll(holder: string): Promise<number> {
    return this.owned.one(async () => {
      const theirs = await this.owned.send({ op: "releaseAll", holder });
      if (theirs) return Number(theirs.count);
      return this.owned.locked(async () => {
        const books = await this.read();
        let n = 0;
        for (const b of books.values()) n += b.releaseAll(holder).length;
        if (n > 0) await this.write(books);
        return n;
      });
    });
  }
}
