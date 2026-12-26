/**
 * A store's file that kesherd and the app change by commands (docs/KESHERD.md, "Step 4"): kesherd makes a change when
 * it is on and answers; else the app makes it. Both hold `<file>.lock` while they read, change and write.
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { withFileLock } from "./store-lock.js";

/** kesherd's largest request body is 1 MB: a bigger change is made by the app. */
const MAX_SENT = 1_000_000;

/** One such file. */
export class OwnedCommands {
  private turn: Promise<unknown> = Promise.resolve();

  /**
   * @param file - The file, directly in KesherAI's data folder.
   * @param path - kesherd's route of its commands (`/store/…`).
   * @param kesherd - Whether and where kesherd runs, asked at each call (none: never).
   */
  constructor(
    readonly file: string,
    private readonly path: string,
    private readonly kesherd?: () => KesherdPortOptions | undefined,
  ) {}

  /**
   * @param run - A change.
   * @returns Its result; changes of this process run one at a time, in the order asked.
   */
  one<T>(run: () => Promise<T>): Promise<T> {
    const next = this.turn.then(run, run);
    this.turn = next.catch(() => undefined);
    return next;
  }

  /**
   * Asks kesherd to make a change. Call it inside {@link one}.
   *
   * @param command - The change.
   * @returns kesherd's answer; undefined when the app must make it (nothing was written).
   * @throws Error when it is not known whether it was written.
   */
  async send(command: unknown): Promise<Record<string, unknown> | undefined> {
    const o = this.kesherd?.();
    if (!o || Buffer.byteLength(JSON.stringify(command)) > MAX_SENT) return undefined;
    const answer = await askKesherdStore("POST", this.path, command, dirname(this.file), o);
    return answer?.status === 200 ? (JSON.parse(answer.body) as Record<string, unknown>) : undefined;
  }

  /**
   * @param run - The app's own read, change and write.
   * @returns Its result, made under the file's lock.
   */
  async locked<T>(run: () => Promise<T>): Promise<T> {
    try {
      await mkdir(dirname(this.file), { recursive: true });
      return await withFileLock(this.file, run);
    } catch {
      // The system's own message names folders of this computer, and these errors can reach a guest.
      throw new Error("It could not be saved. Try again.");
    }
  }

  /**
   * @returns The file's text; undefined when there is none.
   * @throws Error when it is there and cannot be read (a change must not take it for empty).
   */
  async text(): Promise<string | undefined> {
    // Read again when the file is being replaced at that moment (Windows).
    for (let i = 0; ; i++) {
      try {
        return await readFile(this.file, "utf8");
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? "";
        if (code === "ENOENT") return undefined;
        // Without the system's message: it names folders of this computer.
        if (i >= 10 || !["EPERM", "EBUSY", "EACCES"].includes(code)) throw new Error("A saved list could not be read. Try again.");
        await new Promise((ok) => setTimeout(ok, 25));
      }
    }
  }
}
