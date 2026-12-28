import { randomUUID } from "node:crypto";
import { gunzip, gzip } from "node:zlib";
import { promisify } from "node:util";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Conversation, ConversationSummary, Project } from "@kesher/shared";
import { stringifyInSlices } from "./json-slices.js";
import { ChatSaveError, type ChatOwnerClient, type ChatOwnerDone } from "./kesherd-chats.js";

/** The two kinds of item the library stores. */
export type LibraryKind = "projects" | "conversations";
type Kind = LibraryKind;

/** Called after an item is saved or deleted, e.g. to upload it to Google Drive. */
export type LibraryListener = (change: { kind: Kind; id: string; deleted: boolean; value?: { updatedAt: string } }) => void;

/** Name of the folder KesherAI creates inside the user's sync folder. */
export const SYNC_SUBFOLDER = "KesherAI";

/** Files above this size are stored gzip-compressed (losslessly); JSON text shrinks 5–10×. */
const COMPRESS_ABOVE = 64 * 1024;

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/**
 * A library file's bytes: plain JSON, or gzip above {@link COMPRESS_ABOVE}. The compression runs on Node's thread pool,
 * not the main thread (a long run's chat is several MB; gzipSync held every request up while it saved, 06.12).
 *
 * @param value - What to store.
 */
export async function encodeJson(value: unknown): Promise<string | Buffer> {
  // Built in slices so a multi-MB chat does not hold every request for one long JSON.stringify (json-slices.ts).
  const text = (await stringifyInSlices(value)) ?? "null";
  return text.length > COMPRESS_ABOVE ? gzipAsync(text, { level: 6 }) : text;
}

async function writeJsonAtomic(path: string, value: unknown, body?: string | Buffer): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, body ?? (await encodeJson(value)));
  // Windows: a reader or a virus scanner holding the file makes the rename fail for a moment; try again.
  for (let i = 0; ; i++) {
    try {
      await rename(tmp, path);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 8 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) {
        await unlink(tmp).catch(() => undefined);
        throw e;
      }
      await new Promise((r) => setTimeout(r, 25 * (i + 1)));
    }
  }
}

/** Reads a library file, plain or gzip-compressed (recognised by its first two bytes). */
async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    // Windows: a file just written can be held for a moment (antivirus); try again before calling it unreadable.
    let buf: Buffer | undefined;
    for (let i = 0; !buf; i++) {
      try {
        buf = await readFile(path);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (i >= 8 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw e;
        await new Promise((r) => setTimeout(r, 25 * (i + 1)));
      }
    }
    const text = buf[0] === 0x1f && buf[1] === 0x8b ? (await gunzipAsync(buf)).toString("utf8") : buf.toString("utf8");
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function summarize(c: Conversation): ConversationSummary {
  const { messages: _m, events: _e, ...summary } = c;
  return summary;
}

/** By code units, as kesherd compares them: not the computer's locale. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Chat changes the chats' owner has not confirmed: `<id>.json`, or `<id>.deleted`. Only the app writes here. */
const UNSAVED = "unsaved";

/**
 * Saved projects and conversations: one JSON file each under
 * `<data>/library/`, kept in memory for fast lists.
 *
 * When the user sets a sync folder (one that Google Drive for desktop,
 * OneDrive or Dropbox keeps in sync), every save is copied to
 * `<syncFolder>/KesherAI/`, and {@link importFromSync} brings in what other
 * computers saved there. The newer `updatedAt` wins.
 */
/** A chat someone else owns for now (kesherd's `SessionHost`): the app reads their copy and never writes its file. */
export interface ChatElsewhere {
  /** The chat as the owner's copy has it. */
  read(): Conversation;
  /** Sends the changed members to the owner; its events and messages reach it another way. */
  write(c: Conversation): Promise<void>;
}

/** Holds the chats another owner writes. */
export class Library {
  private readonly elsewhere = new Map<string, ChatElsewhere>();
  /** The chats being handed to another owner: a write of one waits, then goes where the chat is. */
  private readonly handing = new Map<string, Promise<void>>();
  private readonly projects = new Map<string, Project>();
  private readonly summaries = new Map<string, ConversationSummary>();
  private readonly listeners = new Set<LibraryListener>();
  /**
   * The last write or delete of each item (`kind/id`), so the next one waits for it. A big chat is encoded in slices
   * (json-slices.ts) and two saves of it can overlap; without this an older, slower save could land after a newer one
   * (or after a delete) and put stale content back on disk.
   */
  private readonly writes = new Map<string, Promise<void>>();
  /** The chats with a side file in `unsaved/`, each with its change's place in call order. */
  private readonly unsaved = new Map<string, number>();
  /** The chats whose delete is not confirmed (a `.deleted` marker on disk): nothing but a later save brings one back. */
  private readonly doomed = new Set<string>();
  /** The place in call order of each item's last delete (`kind/id`). */
  private readonly removedAt = new Map<string, number>();
  private order = 0;
  /** The chats whose patch is on its way: a read of one waits for it. */
  private readonly patching = new Map<string, Promise<unknown>>();
  /** Files of the chats' folder that are no chat, with the time they were read, so they are read once. */
  private readonly skipped = new Map<string, number>();
  /** Goes up with every change of a chat in this run. */
  private changes = 0;
  /** A new one whenever the app writes chat files itself, for kesherd's list. */
  private files: string = randomUUID();
  /**
   * Chats and projects deleted in this run, confirmed or not: reading the library again never lists one. {@link doomed} is the part
   * whose files may still hold the chat; this one also covers a delete still on its way.
   */
  private readonly deleted = new Set<string>();
  private replayed?: Promise<void>;

  /**
   * @param dir - The library folder.
   * @param syncFolder - Returns the current sync folder, if any.
   * @param owner - Writes the chat files in the app's place while it says so (kesherd-chats.ts).
   */
  constructor(
    private readonly dir: string,
    private readonly syncFolder: () => string | undefined,
    private readonly owner?: ChatOwnerClient,
  ) {}

  private path(kind: Kind, id: string, root = this.dir): string {
    if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid id "${id}"`);
    return join(root, kind, `${id}.json`);
  }

  private syncRoot(): string | undefined {
    const folder = this.syncFolder();
    return folder ? join(folder, SYNC_SUBFOLDER) : undefined;
  }

  private unsavedPath(id: string, end: "json" | "deleted" | "replaced.json" = "json"): string {
    this.path("conversations", id);
    return join(this.dir, UNSAVED, `${id}.${end}`);
  }

  /**
   * Keeps a chat's change on disk while its owner has not confirmed it, for the next start. An older change never
   * replaces a newer one.
   */
  private keepAt(id: string, at: number, value: unknown): Promise<void> {
    return this.inOrder("conversations", `${id}:unsaved`, async () => {
      if ((this.unsaved.get(id) ?? 0) > at) return;
      await mkdir(join(this.dir, UNSAVED), { recursive: true });
      await writeJsonAtomic(this.unsavedPath(id), value);
      this.unsaved.set(id, at);
      await this.spare(id);
    });
  }

  /** Drops a chat's side file once a change at least as new is in its place. */
  private settled(id: string, at: number): Promise<void> {
    return this.inOrder("conversations", `${id}:unsaved`, async () => {
      const kept = this.unsaved.get(id);
      if (kept === undefined || kept > at) return;
      await rm(this.unsavedPath(id), { force: true });
      this.unsaved.delete(id);
    });
  }

  /** A change newer than a chat's unconfirmed delete takes its place. */
  private async spare(id: string): Promise<void> {
    if (this.doomed.delete(id)) await rm(this.unsavedPath(id, "deleted"), { force: true });
  }

  /**
   * Puts a chat aside on disk now, without waiting for its owner (the app is closing). Nothing to do while the app is
   * the writer itself.
   *
   * @param c - The chat as it is.
   */
  async keep(c: Conversation): Promise<void> {
    if (this.owner?.holds() && !this.elsewhere.has(c.id)) await this.keepAt(c.id, ++this.order, { ...c, updatedAt: new Date().toISOString() });
  }

  /** Writes what an earlier run could not get its chats' owner to confirm. Before anything else writes this run. */
  private replayUnsaved(): Promise<void> {
    return (this.replayed ??= (async () => {
      const files = await readdir(join(this.dir, UNSAVED)).catch(() => []);
      const root = this.syncRoot();
      for (const file of files) {
        const [, id, end] = /^([\w-]+)\.(json|deleted)$/.exec(file) ?? [];
        if (!id) continue;
        try {
          const path = this.path("conversations", id);
          if (end === "deleted") {
            this.doomed.add(id);
            await rm(path, { force: true });
            if (root) await rm(this.path("conversations", id, root), { force: true }).catch(() => undefined);
          } else {
            const kept = await readJson<Conversation>(join(this.dir, UNSAVED, file));
            if (kept?.id !== id) {
              // Set aside, so a later start cannot put it over a newer chat.
              await rename(join(this.dir, UNSAVED, file), join(this.dir, UNSAVED, `${id}.unreadable.json`));
              continue;
            }
            // Read from here until it is in place; a later save or delete of the chat drops it.
            this.unsaved.set(id, 0);
            // A file that looks newer (a late write, another version of the app) is kept beside it, not lost.
            const there = await readJson<Conversation>(path);
            // Another computer's later change in the sync folder wins, as at any start; ours is kept beside it.
            const remote = root ? await readJson<Conversation>(this.path("conversations", id, root)) : undefined;
            if (remote && remote.updatedAt > kept.updatedAt && remote.updatedAt > (there?.updatedAt ?? "")) {
              await rename(join(this.dir, UNSAVED, file), this.unsavedPath(id, "replaced.json"));
              this.unsaved.delete(id);
              continue;
            }
            await mkdir(join(this.dir, "conversations"), { recursive: true });
            if (there && there.updatedAt > kept.updatedAt) await copyFile(path, this.unsavedPath(id, "replaced.json"));
            await this.persistHere("conversations", id, kept);
          }
          await rm(join(this.dir, UNSAVED, file), { force: true });
          if (end === "deleted") this.doomed.delete(id);
          else this.unsaved.delete(id);
        } catch (err) {
          console.warn(`[library] could not restore an unsaved chat: ${(err as Error).message}`);
        }
      }
    })());
  }

  /** Reads every saved file into memory. Call once at start-up, after {@link importFromSync}. */
  async load(): Promise<void> {
    await this.replayUnsaved();
    for (const kind of ["projects", "conversations"] as const) {
      await mkdir(join(this.dir, kind), { recursive: true });
      for (const file of await readdir(join(this.dir, kind))) {
        if (!file.endsWith(".json") || this.gone(kind, file)) continue;
        const item = await readJson<Project | Conversation>(this.fileOf(kind, file));
        if (!item?.id) continue;
        // Memory is newer than a delete on its way, and than the side file of a change it already holds.
        if (this.deleted.has(item.id)) continue;
        if (kind === "projects") this.projects.set(item.id, item as Project);
        else if (!(this.unsaved.has(item.id) && this.summaries.has(item.id))) this.summaries.set(item.id, summarize(item as Conversation));
      }
    }
  }

  /**
   * Copies files from the sync folder that are newer than (or missing from)
   * this computer's library.
   *
   * @returns How many files were imported.
   */
  async importFromSync(): Promise<number> {
    await this.replayUnsaved();
    const root = this.syncRoot();
    if (!root) return 0;
    let imported = 0;
    for (const kind of ["projects", "conversations"] as const) {
      await mkdir(join(this.dir, kind), { recursive: true });
      const files = await readdir(join(root, kind)).catch(() => []);
      for (const file of files) {
        if (!file.endsWith(".json") || this.gone(kind, file)) continue;
        const remote = await readJson<{ id: string; updatedAt: string }>(join(root, kind, file));
        if (!remote?.id) continue;
        const local = await readJson<{ updatedAt: string }>(this.fileOf(kind, file));
        if (local && local.updatedAt >= remote.updatedAt) continue;
        if (await this.importOne(kind, root, file, remote.id)) imported++;
      }
    }
    return imported;
  }

  /**
   * Copies one item from the sync folder, in its turn among its writes: after a delete on its way (which also removes
   * the folder's copy), so both files are read again here.
   */
  private async importOne(kind: Kind, root: string, file: string, id: string): Promise<boolean> {
    const at = ++this.order;
    let done = false;
    await this.inOrder(kind, id, async () => {
      // A delete asked for meanwhile runs after this: nothing to copy.
      if (this.gone(kind, file) || this.deletedSince(kind, id, at) || (kind === "conversations" && this.elsewhere.has(id))) return;
      const remote = await readJson<{ id: string; updatedAt: string }>(join(root, kind, file));
      if (remote?.id !== id) return;
      const local = await readJson<{ updatedAt: string }>(this.fileOf(kind, file));
      if (local && local.updatedAt >= remote.updatedAt) return;
      // While the owner writes the chat files, the app does not copy over one.
      // (A file under another name, such as a sync conflict's copy, is not a chat's own file.)
      if (kind === "conversations" && this.owner?.holds() && file === `${id}.json`) {
        try {
          this.changes++;
          this.deleted.delete(id);
          await this.applyNow(kind, remote as Conversation);
          await this.settled(id, at);
          if (!this.deletedSince(kind, id, at)) this.summaries.set(id, summarize(remote as Conversation));
        } catch (e) {
          if (!(e instanceof ChatSaveError)) throw e;
          console.warn(`[library] ${e.message}`);
          return;
        }
      } else await copyFile(join(root, kind, file), join(this.dir, kind, file));
      done = true;
      this.files = randomUUID();
    });
    return done;
  }

  private deletedSince(kind: Kind, id: string, at: number): boolean {
    return (this.removedAt.get(`${kind}/${id}`) ?? 0) > at;
  }

  /**
   * Copies the whole library to the sync folder (used when the user first sets one).
   *
   * @returns How many files were copied.
   */
  async exportToSync(): Promise<number> {
    const root = this.syncRoot();
    if (!root) return 0;
    let count = 0;
    for (const kind of ["projects", "conversations"] as const) {
      await mkdir(join(root, kind), { recursive: true });
      for (const file of await readdir(join(this.dir, kind)).catch(() => [])) {
        if (!file.endsWith(".json") || this.gone(kind, file)) continue;
        // In its turn among the item's writes: a delete on its way removes the folder's copy before this looks.
        await this.inOrder(kind, file.slice(0, -5), async () => {
          if (this.gone(kind, file)) return;
          try {
            await copyFile(this.fileOf(kind, file), join(root, kind, file));
            count++;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          }
        });
      }
    }
    return count;
  }

  /**
   * Subscribes to saves and deletions.
   *
   * @param listener - Called after each change.
   * @returns A function that unsubscribes.
   */
  onChange(listener: LibraryListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** @returns Every item's kind, id and `updatedAt`, for syncing. */
  items(): Array<{ kind: Kind; id: string; updatedAt: string }> {
    return [
      ...[...this.projects.values()].map((p) => ({ kind: "projects" as const, id: p.id, updatedAt: p.updatedAt })),
      ...[...this.summaries.values()].map((c) => ({ kind: "conversations" as const, id: c.id, updatedAt: c.updatedAt })),
    ];
  }

  /**
   * Reads one item as saved on disk.
   *
   * @param kind - Kind.
   * @param id - Id.
   * @returns The item, or `undefined`.
   */
  async read(kind: Kind, id: string): Promise<({ updatedAt: string } & Record<string, unknown>) | undefined> {
    return readJson(this.current(kind, id));
  }

  /**
   * @param id - Conversation id.
   * @returns True while the chat's newest content is in the side file, not in the chat's own file.
   */
  hasUnsaved(id: string): boolean {
    return this.unsaved.has(id);
  }

  /** A library file of a chat that was deleted, with the delete still unconfirmed. */
  private gone(kind: Kind, file: string): boolean {
    return kind === "conversations" && this.doomed.has(file.slice(0, -5));
  }

  /** Where the newest content of a file of the library folder is, whatever its name. */
  private fileOf(kind: Kind, file: string): string {
    const id = file.slice(0, -5);
    return kind === "conversations" && this.unsaved.has(id) ? this.unsavedPath(id) : join(this.dir, kind, file);
  }

  /** Where an item's newest content is. */
  private current(kind: Kind, id: string): string {
    return kind === "conversations" && this.unsaved.has(id) ? this.unsavedPath(id) : this.path(kind, id);
  }

  /**
   * Stores an item that came from another computer (through Google Drive),
   * keeping its `updatedAt` and without notifying listeners — so it is not
   * uploaded straight back.
   *
   * @param kind - Kind.
   * @param value - The item.
   */
  async applyRemote(kind: Kind, value: Project | Conversation): Promise<void> {
    if (value?.id && kind === "conversations") await this.handing.get(value.id);
    if (!value?.id || (kind === "conversations" && (this.doomed.has(value.id) || this.elsewhere.has(value.id)))) return;
    // A copy fetched while its delete is still on its way must not put it back.
    if (this.deleted.has(value.id) && this.writes.has(`${kind}/${value.id}`)) return;
    const at = ++this.order;
    if (kind === "conversations") this.changes++;
    this.deleted.delete(value.id);
    await this.inOrder(kind, value.id, async () => {
      await this.applyNow(kind, value);
      if (kind === "conversations") await this.settled(value.id, at);
    });
    if (this.deletedSince(kind, value.id, at)) return;
    if (kind === "projects") this.projects.set(value.id, value as Project);
    else this.summaries.set(value.id, summarize(value as Conversation));
  }

  private async applyNow(kind: Kind, value: Project | Conversation): Promise<void> {
    const path = this.path(kind, value.id);
    if (kind === "conversations" && this.owner) {
      const done = await this.owner.save(value.id, async () => (await stringifyInSlices(value)) ?? "null", false);
      if (done !== "local") return;
    }
    await mkdir(join(this.dir, kind), { recursive: true });
    await writeJsonAtomic(path, value);
    this.files = randomUUID();
  }

  /**
   * Runs one write or delete of an item after the earlier ones of the same item, in call order.
   *
   * @param kind - Kind.
   * @param id - Id.
   * @param job - The write or delete.
   */
  private inOrder(kind: Kind, id: string, job: () => Promise<void>): Promise<void> {
    const key = `${kind}/${id}`;
    const run = (this.writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(job);
    const tail = run.catch(() => undefined);
    this.writes.set(key, tail);
    // Forget the item once its last write is done, so the map holds only items being written.
    void tail.then(() => {
      if (this.writes.get(key) === tail) this.writes.delete(key);
    });
    return run;
  }

  private persist(kind: Kind, id: string, value: unknown): Promise<void> {
    const at = ++this.order;
    return this.inOrder(kind, id, () => this.persistNow(kind, id, value, at));
  }

  private async persistNow(kind: Kind, id: string, value: unknown, at: number): Promise<void> {
    if (!(await this.persistByOwner(kind, id, value, at))) await this.persistHere(kind, id, value);
    if (kind === "conversations") {
      await this.settled(id, at);
      await this.spare(id);
    }
    this.listeners.forEach((l) => l({ kind, id, deleted: false, value: value as { updatedAt: string } }));
  }

  /** A chat written by its owner, stamp and sync copy included; false when the app must write it. */
  private async persistByOwner(kind: Kind, id: string, value: unknown, at: number): Promise<boolean> {
    if (kind !== "conversations" || !this.owner) return false;
    const path = this.path(kind, id);
    const done = await this.owner.save(id, async () => (await stringifyInSlices(value)) ?? "null", true, () => this.keepAt(id, at, value));
    if (done === "local") return false;
    if (done.updatedAt) (value as { updatedAt: string }).updatedAt = done.updatedAt;
    if (done.copyError) console.warn(`[library] could not write to the sync folder: ${done.copyError}`);
    await this.copyPastOwner(id, done, path);
    return true;
  }

  /** kesherd reads the sync folder from the saved settings; a folder not saved yet gets its copy here. */
  private async copyPastOwner(id: string, done: ChatOwnerDone, path: string): Promise<void> {
    const root = this.syncRoot();
    if (!root || !done.updatedAt || done.sync === this.syncFolder()) return;
    try {
      await mkdir(join(root, "conversations"), { recursive: true });
      await copyFile(path, this.path("conversations", id, root));
    } catch (err) {
      console.warn(`[library] could not write to the sync folder: ${(err as Error).message}`);
    }
  }

  private async persistHere(kind: Kind, id: string, value: unknown): Promise<void> {
    await mkdir(join(this.dir, kind), { recursive: true });
    // Encoded once for both copies (the sync folder's copy compressed it a second time before).
    const body = await encodeJson(value);
    await writeJsonAtomic(this.path(kind, id), value, body);
    this.files = randomUUID();
    const root = this.syncRoot();
    if (root) {
      try {
        await mkdir(join(root, kind), { recursive: true });
        await writeJsonAtomic(this.path(kind, id, root), value, body);
      } catch (err) {
        console.warn(`[library] could not write to the sync folder: ${(err as Error).message}`);
      }
    }
  }

  private remove(kind: Kind, id: string): Promise<void> {
    const at = ++this.order;
    this.removedAt.set(`${kind}/${id}`, at);
    return this.inOrder(kind, id, () => this.removeNow(kind, id, at));
  }

  private async removeNow(kind: Kind, id: string, at: number): Promise<void> {
    const path = this.path(kind, id);
    let marked = false;
    const mark = async () => {
      this.doomed.add(id);
      await mkdir(join(this.dir, UNSAVED), { recursive: true });
      await writeFile(this.unsavedPath(id, "deleted"), "");
      marked = true;
    };
    // The deleted chat's side file must not bring it back.
    if (kind === "conversations") await this.settled(id, at);
    let done: Awaited<ReturnType<ChatOwnerClient["remove"]>>;
    try {
      done = kind === "conversations" && this.owner ? await this.owner.remove(id, mark) : "local";
    } catch (e) {
      // The next start deletes it; the other copies are told now, or a later sync would download it again.
      if (marked) this.listeners.forEach((l) => l({ kind, id, deleted: true }));
      throw e;
    }
    if (done === "local") {
      await rm(path, { force: true });
      this.files = randomUUID();
    }
    if (kind === "conversations") await this.spare(id);
    const root = this.syncRoot();
    if (root && (done === "local" || done.sync !== this.syncFolder())) await rm(this.path(kind, id, root), { force: true }).catch(() => undefined);
    this.listeners.forEach((l) => l({ kind, id, deleted: true }));
  }

  /** @returns Projects, by name. */
  listProjects(): Project[] {
    return [...this.projects.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * @param id - Project id.
   * @returns The project, or `undefined`.
   */
  getProject(id: string): Project | undefined {
    return this.projects.get(id);
  }

  /**
   * Creates or updates a project.
   *
   * @param p - Project; `updatedAt` is set here.
   * @returns The saved project.
   */
  async saveProject(p: Project): Promise<Project> {
    const saved = { ...p, updatedAt: new Date().toISOString() };
    this.projects.set(saved.id, saved);
    this.deleted.delete(saved.id);
    await this.persist("projects", saved.id, saved);
    return saved;
  }

  /**
   * Deletes a project. Its conversations stay, moved out of the project.
   *
   * @param id - Project id.
   */
  async deleteProject(id: string): Promise<void> {
    this.deleted.add(id);
    this.projects.delete(id);
    await this.remove("projects", id);
    for (const s of this.summaries.values()) {
      if (s.projectId !== id) continue;
      const c = await this.getConversation(s.id);
      // One chat its owner did not confirm (it is kept in `unsaved/`) must not leave the others in the project.
      if (c)
        await this.saveConversation({ ...c, projectId: null }).catch((e) => {
          if (!(e instanceof ChatSaveError)) throw e;
          console.warn(`[library] ${e.message}`);
        });
    }
  }

  /**
   * @param projectId - Only this project's (`null` = conversations without a project); omit for all.
   * @returns Conversation summaries, newest first; equal times by id (kesherd sorts the same way).
   */
  listConversations(projectId?: string | null): ConversationSummary[] {
    return [...this.summaries.values()]
      .filter((s) => projectId === undefined || s.projectId === projectId)
      .sort((a, b) => compare(b.updatedAt, a.updatedAt) || compare(a.id, b.id));
  }

  /**
   * {@link listConversations} as kesherd holds it, while it writes the chats. Its answer is used only when nothing is on
   * its way to disk and it names the same chats with the same times as this memory: a deleted chat cannot come back
   * through it, and an unsaved change is not hidden by it.
   *
   * @param projectId - As in {@link listConversations}.
   * @returns Conversation summaries, newest first.
   */
  async conversationList(projectId?: string | null): Promise<ConversationSummary[]> {
    await this.adoptNewChats();
    const settled = () => !this.writes.size && !this.unsaved.size;
    if (this.owner && settled()) {
      const before = this.changes;
      const theirs = await this.owner.summaries(this.files);
      if (theirs && before === this.changes && settled() && this.sameChats(theirs)) {
        return projectId === undefined ? theirs : theirs.filter((s) => s.projectId === projectId);
      }
    }
    return this.listConversations(projectId);
  }

  /**
   * The chat list a page shows: this memory, which {@link conversationList} must match anyway before it uses
   * kesherd's. Asking kesherd sends every chat's summary (agent runs included) over to be compared, so it costs more
   * with every run, for the same answer.
   *
   * @param projectId - As in {@link listConversations}.
   * @returns Conversation summaries, newest first.
   */
  async shownChats(projectId?: string | null): Promise<ConversationSummary[]> {
    await this.adoptNewChats();
    return this.listConversations(projectId);
  }

  /**
   * The chats to remove: those `pick` takes from {@link conversationList}, and only if it takes them from this memory
   * too, so kesherd's list can make a removal smaller, never bigger.
   *
   * @param pick - The ids to remove, from a list of chats.
   * @returns The ids both lists give.
   */
  async chatsToRemove(pick: (chats: ConversationSummary[]) => string[]): Promise<string[]> {
    const theirs = pick(await this.conversationList());
    const mine = new Set(pick(this.listConversations()));
    return theirs.filter((id) => mine.has(id));
  }

  /** Lists the chats put into the folder by hand or by another program since the start (a chat file is the truth). */
  private async adoptNewChats(): Promise<void> {
    const folder = join(this.dir, "conversations");
    for (const file of await readdir(folder).catch(() => [])) {
      const id = file.slice(0, -5);
      const busy = () => this.summaries.has(id) || this.doomed.has(id) || this.writes.has(`conversations/${id}`);
      if (!file.endsWith(".json") || !/^[\w-]+$/.test(id) || busy()) continue;
      const changed = (await stat(join(folder, file)).catch(() => undefined))?.mtimeMs;
      if (changed === undefined || this.skipped.get(id) === changed) continue;
      const at = this.order;
      const c = await readJson<Conversation>(this.path("conversations", id));
      if (c?.id !== id || typeof c.updatedAt !== "string") this.skipped.set(id, changed);
      else if (!busy() && !this.deletedSince("conversations", id, at)) {
        this.deleted.delete(id);
        this.changes++;
        this.summaries.set(id, summarize(c));
      }
    }
  }

  private sameChats(theirs: ConversationSummary[]): boolean {
    return (
      theirs.length === this.summaries.size &&
      new Set(theirs.map((t) => t.id)).size === theirs.length &&
      theirs.every((t) => this.summaries.get(t.id)?.updatedAt === t.updatedAt)
    );
  }

  /**
   * @param id - Conversation id.
   * @returns Its summary (no disk read), or `undefined`.
   */
  summary(id: string): ConversationSummary | undefined {
    return this.summaries.get(id);
  }

  /**
   * @param id - Conversation id.
   * @returns The full conversation, or `undefined`.
   */
  async getConversation(id: string): Promise<Conversation | undefined> {
    const held = this.elsewhere.get(id);
    if (held) return held.read();
    await this.patching.get(id);
    if (!this.summaries.has(id)) return undefined;
    return readJson<Conversation>(this.current("conversations", id));
  }

  /**
   * Saves a conversation.
   *
   * @param c - Conversation; `updatedAt` is set here.
   * @returns The saved conversation.
   */
  async saveConversation(c: Conversation): Promise<Conversation> {
    const handing = this.handing.get(c.id);
    if (handing) await handing;
    const held = this.elsewhere.get(c.id);
    if (held) {
      await held.write(c);
      this.noteElsewhere(held.read());
      return c;
    }
    const saved = { ...c, updatedAt: new Date().toISOString() };
    const summary = summarize(saved);
    this.changes++;
    this.deleted.delete(saved.id);
    this.summaries.set(saved.id, summary);
    await this.persist("conversations", saved.id, saved);
    // The chats' owner stamps the file itself.
    summary.updatedAt = saved.updatedAt;
    return saved;
  }

  /**
   * Hands a chat to another owner, or (without one) takes it back. While it is held, a save goes to the owner and
   * nothing here writes the file.
   *
   * @param id - Conversation id.
   * @param holder - The owner's copy; none to take the chat back.
   */
  holdElsewhere(id: string, holder?: ChatElsewhere): void {
    if (holder) this.elsewhere.set(id, holder);
    else this.elsewhere.delete(id);
  }

  /**
   * Gives a chat to another owner, between its writes: the ones asked before are on disk when `take` starts, and the
   * ones asked meanwhile wait for it.
   *
   * @param id - Conversation id.
   * @param take - Takes the chat ({@link holdElsewhere}).
   * @returns False, with `take` not called: the chat has a change that is not in its file yet.
   */
  async handOver(id: string, take: () => Promise<void>): Promise<boolean> {
    let done!: () => void;
    this.handing.set(id, new Promise<void>((resolve) => (done = resolve)));
    try {
      let handed = false;
      await this.inOrder("conversations", id, async () => {
        await this.patching.get(id);
        if (this.unsaved.has(id)) return;
        await take();
        handed = true;
      });
      return handed;
    } finally {
      this.handing.delete(id);
      done();
    }
  }

  /** @returns True while another owner writes the chat. */
  isHeld(id: string): boolean {
    return this.elsewhere.has(id);
  }

  /**
   * A held chat its owner wrote to disk: listed as it is, and told to what follows the saves (sync, history).
   *
   * @param c - The chat.
   */
  savedElsewhere(c: Conversation): void {
    this.noteElsewhere(c);
    this.listeners.forEach((l) => l({ kind: "conversations", id: c.id, deleted: false, value: c }));
  }

  /**
   * A chat its owner gave back: read from its file again, and told as saved (its last write may be news).
   *
   * @param id - Conversation id.
   */
  async takeBack(id: string): Promise<void> {
    const c = this.summaries.has(id) ? await readJson<Conversation>(this.current("conversations", id)) : undefined;
    if (!c || this.elsewhere.has(id)) return;
    this.files = randomUUID();
    this.savedElsewhere(c);
  }

  /**
   * Keeps a chat on disk beside its file, for the next start (its owner did not confirm it wrote it).
   *
   * @param c - The chat as the app has it.
   */
  async keepAside(c: Conversation): Promise<void> {
    await this.keepAt(c.id, ++this.order, { ...c, updatedAt: new Date().toISOString() });
  }

  /**
   * Lists a held chat as its owner now has it; nothing is written.
   *
   * @param c - The chat.
   */
  noteElsewhere(c: Conversation): void {
    this.changes++;
    this.summaries.set(c.id, summarize(c));
  }

  /**
   * A `PATCH` of a chat that has no open session, applied to its file by the chats' owner.
   *
   * @param id - Conversation id.
   * @param changes - The members that change; one set to `undefined` is taken off.
   * @returns The new summary, or `undefined`: nothing was written, and the app makes the change itself.
   */
  async patchConversation(id: string, changes: Record<string, unknown>): Promise<ConversationSummary | undefined> {
    const handing = this.handing.get(id);
    if (handing) await handing;
    const owner = this.owner;
    const before = this.summaries.get(id);
    if (!owner || !before || this.unsaved.has(id) || this.elsewhere.has(id)) return undefined;
    this.changes++;
    const at = ++this.order;
    let patched: ConversationSummary | undefined;
    // A save or delete asked meanwhile is newer than what the patch gives.
    const show = (summary: ConversationSummary) => {
      if (this.summaries.get(id) === before && !this.deletedSince("conversations", id, at)) this.summaries.set(id, summary);
    };
    const run = this.inOrder("conversations", id, async () => {
      if (this.unsaved.has(id) || this.deletedSince("conversations", id, at)) return;
      const path = this.path("conversations", id);
      let done: Awaited<ReturnType<ChatOwnerClient["patch"]>>;
      try {
        done = await owner.patch(id, changes);
      } catch (e) {
        // Not confirmed: the file may hold the change or not.
        const c = await readJson<Conversation>(path);
        if (c) show(summarize(c));
        throw e;
      }
      if (done === "local" || !done.summary) return;
      patched = done.summary;
      show(patched);
      if (done.copyError) console.warn(`[library] could not write to the sync folder: ${done.copyError}`);
      await this.copyPastOwner(id, done, path);
      this.listeners.forEach((l) => l({ kind: "conversations", id, deleted: false, value: patched! }));
    });
    const pending = run.catch(() => undefined);
    this.patching.set(id, pending);
    await run.finally(() => {
      if (this.patching.get(id) === pending) this.patching.delete(id);
    });
    return patched;
  }

  /** @param id - Conversation to delete. */
  async deleteConversation(id: string): Promise<void> {
    this.changes++;
    this.deleted.add(id);
    this.summaries.delete(id);
    await this.remove("conversations", id);
  }
}

/**
 * Checks that a folder exists and can be written, for the sync-folder setting.
 *
 * @param folder - Absolute path.
 * @throws Error with a readable message otherwise.
 */
export async function assertWritableFolder(folder: string): Promise<void> {
  const info = await stat(folder).catch(() => undefined);
  if (!info?.isDirectory()) throw new Error(`${folder} is not a folder on this computer.`);
  const probe = join(folder, `.kesher-write-test-${randomUUID()}`);
  await writeFile(probe, "ok").catch(() => {
    throw new Error(`KesherAI cannot write to ${folder}.`);
  });
  await rm(probe, { force: true });
}
