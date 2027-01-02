/**
 * The phone commands already taken (`approval_answer`, `command`, `cancel`), by envelope id, so the same envelope
 * delivered again is not carried out again, also after a restart. An envelope's `ttl` is not part of what is sealed,
 * so how long an id is kept does not depend on it: a timed command is kept for as long as its time could still pass
 * `commandStale`, one with no time for as long as the hub keeps any message.
 */
import { readFile } from "node:fs/promises";
import { COMMAND_SKEW_MS, HUB_LIMITS } from "@kesher/shared";
import { writeJsonAtomic } from "./safe-json.js";

/** From when it was taken: its time is at most the skew ahead, then it passes for the hub's wait and the skew. */
const TIMED_MS = HUB_LIMITS.approvalTtl * 1000 + 2 * COMMAND_SKEW_MS;
const UNTIMED_MS = HUB_LIMITS.maxTtl * 1000;
/** How many ids are kept at most (the oldest go first). */
const MAX = 5000;

/**
 * - `new`: not seen, and written down; carry it out.
 * - `seen`: taken before.
 * - `old`: sent before a memory that could not be read, so it may have been taken.
 * - `unsaved`: it could not be written down.
 */
export type Taken = "new" | "seen" | "old" | "unsaved";

/** The memory of one PC. */
export class CommandMemory {
  private readonly until = new Map<string, number>();
  /** A timed command sent before this may have been taken and forgotten. */
  private floor = 0;
  private loading?: Promise<void>;
  private saving: Promise<unknown> = Promise.resolve();

  /**
   * @param file - Where it is kept across restarts; with none it lives as long as the process.
   * @param now - The PC's clock (ms).
   */
  constructor(
    private readonly file: string | undefined,
    private readonly now: () => number,
  ) {}

  /**
   * Records a command, and writes it down before answering.
   *
   * @param id - The envelope id.
   * @param at - The sealed send time, when the phone put one.
   * @returns Whether to carry it out.
   */
  async take(id: string, at: number | undefined): Promise<Taken> {
    await (this.loading ??= this.load());
    const now = this.now();
    for (const [k, until] of this.until) if (until < now) this.until.delete(k);
    if (this.until.has(id)) return "seen";
    if (at !== undefined && at < this.floor) return "old";
    this.until.set(id, now + (at === undefined ? UNTIMED_MS : TIMED_MS));
    for (const k of this.until.keys()) {
      if (this.until.size <= MAX) break;
      this.until.delete(k);
    }
    const file = this.file;
    if (!file) return "new";
    const saved = this.saving.then(() => writeJsonAtomic(file, { floor: this.floor, ids: [...this.until] }));
    this.saving = saved.catch(() => undefined);
    return saved.then(
      (): Taken => "new",
      (): Taken => "unsaved",
    );
  }

  private async load(): Promise<void> {
    if (!this.file) return;
    try {
      const m = JSON.parse(await readFile(this.file, "utf8")) as { floor: unknown; ids: unknown };
      if (typeof m.floor !== "number" || !Array.isArray(m.ids)) throw new Error("not a command memory");
      for (const [id, until] of m.ids as Array<[string, number]>) this.until.set(id, until);
      this.floor = m.floor;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.floor = this.now();
    }
  }
}
