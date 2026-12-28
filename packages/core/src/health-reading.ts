/**
 * PC Health's reading as the page gets it: at once. The folder walks take seconds, so the last full reading (kept in
 * `health-reading.json`, so a restart has it too) is answered with its time while a new one runs in the background.
 * Before the first full reading exists, a quick one without folder sizes is answered. Memory, processor and card
 * numbers are the guard's current ones in every answer.
 */
import { join } from "node:path";
import { guardReading, type HealthReading } from "./pc-health.js";
import { isRecord, readJsonOr, writeJsonAtomic } from "./safe-json.js";
import { LastReading } from "./single-flight.js";

/** A full reading counts as fresh this long (ms). */
const FRESH_MS = 60_000;

/** What the guard reads all the time (see `readHealth`). */
type Guard = Parameters<typeof guardReading>[0];

/** The page's reading and how current it is. */
export interface HealthAnswer {
  reading: HealthReading;
  /** A newer full reading is being made now: ask again soon. */
  refreshing: boolean;
  /** No full reading yet: folder sizes are missing. */
  measuring: boolean;
}

/** The kept reading of one data folder. */
export class HealthReadings {
  private readonly full: LastReading<HealthReading>;
  private readonly file: string;
  private loaded: Promise<void> | undefined;
  private closed = false;

  /**
   * @param root - The data folder.
   * @param read - Reads the computer; `walks: false` leaves the folder sizes out.
   * @param guard - The guard's last readings.
   * @param failed - A background reading failed.
   * @param now - The clock (tests pass their own).
   */
  constructor(
    root: string,
    private readonly read: (walks: boolean) => Promise<HealthReading>,
    private readonly guard: () => Guard,
    private readonly failed: (err: Error) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(root, "health-reading.json");
    this.full = new LastReading(
      async () => {
        const r = await this.read(true);
        if (!this.closed) await writeJsonAtomic(this.file, r).catch(() => undefined);
        return r;
      },
      FRESH_MS,
      now,
    );
  }

  /** A full reading made now (the daily check). */
  fresh(): Promise<HealthReading> {
    return this.full.refresh();
  }

  /** Nothing is written into the data folder after this. */
  close(): void {
    this.closed = true;
  }

  /**
   * The answer for the page, without waiting for any folder walk.
   *
   * @param again - The person asked to check again: a new full reading starts even if the kept one is fresh.
   */
  async page(again: boolean): Promise<HealthAnswer> {
    await (this.loaded ??= this.load());
    const kept = this.full.peek();
    if (again || !kept || this.now() - kept.at >= FRESH_MS) void this.full.refresh().catch(this.failed);
    const reading = kept ? { ...kept.value, ...guardReading(this.guard()) } : await this.read(false);
    return { reading, refreshing: this.full.refreshing, measuring: !kept };
  }

  /** The reading saved by an earlier run (a damaged or old-shaped file counts as none). */
  private async load(): Promise<void> {
    const ok = (v: unknown): v is HealthReading => isRecord(v) && typeof v.at === "string" && Number.isFinite(Date.parse(v.at)) && Array.isArray(v.drives) && Array.isArray(v.kesher) && Array.isArray(v.startup) && Array.isArray(v.gpus) && isRecord(v.ram);
    const saved = await readJsonOr<HealthReading | null>(this.file, null, (v): v is HealthReading | null => v === null || ok(v));
    if (saved) this.full.seed(saved, Date.parse(saved.at));
  }
}
