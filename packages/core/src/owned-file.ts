/**
 * A JSON file that kesherd can own as a whole (docs/KESHERD.md, "D2"). The app keeps the rules: it reads the text, makes
 * the new text, and whoever writes (kesherd when it runs, else the app) does so under the file's lock and only over the
 * text the change was made from.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdKeeps, storeNotSaved } from "./kesherd-stores.js";
import { withFileLock, writeDurable } from "./store-lock.js";

/** kesherd's usual largest request body is 1 MB: a bigger change is written by the app, unless kesherd owns the store. */
const MAX_SENT = 1_000_000;

/**
 * The names kesherd knows: one fixed file in the data folder (port/store_file.rs), or one item's file of canvases
 * (port/canvas.rs), documents, sheets, decks, pages and idea
 * sessions and study courses (port/item_store.rs) and design proposals
 * (port/design_proposals.rs).
 */
export type OwnedName = `course/${string}` | `canvas/${string}` | `${"doc" | "sheet" | "deck" | "page" | "idea"}/${string}` | `design-proposal/${string}` | "memory" | "personas" | "stremio" | "timers" | "scheduled-runs" | "coach" | `study-${"goal" | "prefs" | "grades" | "timetable" | "energy" | "activity" | "recordings" | "removed" | "plans"}`;

/** A change: the file's new text (none: leave it) and what the caller gets. */
export interface FileChange<T> {
  text?: string;
  result: T;
}

/** One owned file. */
export class OwnedFile {
  private turn: Promise<unknown> = Promise.resolve();

  /**
   * @param file - The file.
   * @param name - Its name at kesherd.
   * @param kesherd - Whether and where kesherd runs, asked at each call (none: never).
   * @param data - KesherAI's data folder, when the file is not directly in it.
   * @param mode - The mode of a file the app writes.
   * @param asIs - A damaged file is not copied aside: the change gets its text and decides (it may throw).
   */
  constructor(
    private readonly file: string,
    private readonly name: OwnedName,
    private readonly kesherd?: () => KesherdPortOptions | undefined,
    private readonly data: string = dirname(file),
    private readonly mode?: number,
    private readonly asIs = false,
  ) {}

  private async ask(method: "GET" | "POST" | "DELETE", body?: unknown) {
    const o = this.kesherd?.();
    const path = this.name.includes("/") ? `/store/${this.name}` : `/store/file/${this.name}`;
    return o ? askKesherdStore(method, path, body, this.data, o) : undefined;
  }

  /** What kesherd read: `null` for no file; undefined when the app must read it itself. */
  private async fromKesherd(): Promise<string | null | undefined> {
    const answer = await this.ask("GET");
    if (answer?.status !== 200) return undefined;
    try {
      const { text } = JSON.parse(answer.body) as { text?: unknown };
      return typeof text === "string" || text === null ? text : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether kesherd owns this store (kesherd-stores.ts): the app then never writes its files. */
  private kept(): Promise<boolean> {
    return kesherdKeeps(this.data, this.name);
  }

  /** @returns The file's text; undefined when it is not there or cannot be read. */
  async read(): Promise<string | undefined> {
    const theirs = await this.fromKesherd();
    if (theirs !== undefined) return theirs ?? undefined;
    return readFile(this.file, "utf8").catch(() => undefined);
  }

  /**
   * Read, change and write, one at a time here and against kesherd.
   *
   * @param change - Makes the new text from the text now (undefined: no file, or a damaged one, which is kept aside).
   * It may run again, so it changes nothing outside itself.
   * @returns The change's result.
   * @throws Error when the change throws, the file is there but cannot be read, or it is unknown whether it was saved.
   */
  update<T>(change: (text: string | undefined) => FileChange<T>): Promise<T> {
    const run = async () => {
      for (let i = 0; i < 5; i++) {
        const was = await this.fromKesherd();
        if (was === undefined) break;
        const made = change(was ?? undefined);
        if (made.text === undefined) return made.result;
        const kept = await this.kept();
        // kesherd leaves a text with U+FFFD to the app; escaped, the JSON says the same and it writes it.
        const text = kept ? made.text.replaceAll("\uFFFD", "\\ufffd") : made.text;
        const body = { was: was === null ? null : createHash("sha256").update(was, "utf8").digest("hex"), text };
        if (!kept && Buffer.byteLength(JSON.stringify(body)) > MAX_SENT) break;
        // kesherd locks beside the file, so its folder must be there.
        if (kept) await mkdir(dirname(this.file), { recursive: true });
        const answer = await this.ask("POST", body);
        if (answer?.status === 200) return made.result;
        if (!answer) break;
      }
      // Nothing was written by kesherd: the app does it, unless the store is kesherd's.
      if (await this.kept()) throw storeNotSaved();
      await mkdir(dirname(this.file), { recursive: true });
      return withFileLock(this.file, async () => {
        const made = change(await this.readForWrite());
        if (made.text !== undefined) await writeDurable(this.file, made.text, this.mode);
        return made.result;
      });
    };
    const next = this.turn.then(run, run);
    this.turn = next;
    return next;
  }

  /**
   * Deletes the file, one at a time here and against kesherd; no file is fine. Only for the stores kesherd can delete
   * from (canvases).
   *
   * @throws Error when it cannot be deleted, or it is unknown whether it was.
   */
  remove(): Promise<void> {
    const run = async () => {
      const kept = await this.kept();
      if (kept) await mkdir(dirname(this.file), { recursive: true });
      if ((await this.ask("DELETE"))?.status === 200) return;
      if (kept) throw storeNotSaved();
      await mkdir(dirname(this.file), { recursive: true });
      await withFileLock(this.file, () => rm(this.file, { force: true }));
    };
    const next = this.turn.then(run, run);
    this.turn = next;
    return next;
  }

  /** The text as it is. A damaged file is copied aside first, so writing over it loses nothing. */
  private async readForWrite(): Promise<string | undefined> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (e) {
      // A file that is there but cannot be read now must not be written over.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    if (this.asIs) return text;
    try {
      JSON.parse(text);
      return text;
    } catch {
      await copyFile(this.file, `${this.file}.damaged-${Date.now()}`);
      return undefined;
    }
  }
}
