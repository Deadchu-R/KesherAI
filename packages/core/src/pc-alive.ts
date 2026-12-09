/**
 * "Was the PC down?" (Roee 9.12: a Windows update restart left the PC at the sign-in screen all night, so the night's
 * work did not run and nothing said why). KesherAI writes a "last alive" time every minute into one tiny file in its
 * data folder. At the next start the gap to that time is the downtime; the system's boot time says whether Windows
 * restarted (and so how long the PC waited at the sign-in screen, since KesherAI starts only after sign-in). The
 * records (the last {@link KEEP}) feed the status line, the hub, the chat and the morning data. The decision logic is
 * pure and tested in `@kesher/shared` (`pc-downtime.ts`); this file only keeps the times.
 *
 * Nothing here reads the Windows Event Log, a password or any setting: the boot time is `os.uptime()`.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { uptime } from "node:os";
import { cleanDowntime, detectDowntime, recentDowntime, type DowntimeRecord } from "@kesher/shared";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/** How many records are kept. */
export const KEEP = 20;

/** How often the "alive" time is written (ms). A crash loses at most this much. */
export const BEAT_MS = 60_000;

/** What the file holds. */
interface AliveFile {
  lastAliveAt?: number;
  /** The app said it was closing (or updating) at this time. */
  goodbyeAt?: number;
  records: DowntimeRecord[];
}

/** Where the times come from (tests pass their own). */
export interface PcAliveClock {
  now(): number;
  /** The system's uptime in seconds. */
  uptimeSec(): number;
}

const SYSTEM_CLOCK: PcAliveClock = { now: () => Date.now(), uptimeSec: () => uptime() };

/** Keeps the "last alive" time and the downtime records. */
export class PcAlive {
  private readonly file: string;
  private state: AliveFile = { records: [] };
  private timer?: NodeJS.Timeout;

  /**
   * @param dir - KesherAI's data folder (the file `pc-alive.json` lives there).
   * @param clock - The clock and uptime (default: the system's).
   */
  constructor(dir: string, private readonly clock: PcAliveClock = SYSTEM_CLOCK) {
    this.file = join(dir, "pc-alive.json");
  }

  /**
   * Reads the file, finds out whether the PC was down before this start, records it, and starts the minute beat.
   * Never throws: a missing or damaged file is a first start.
   *
   * @returns This start's record, or undefined when there was none (a first start or a short restart).
   */
  async start(): Promise<DowntimeRecord | undefined> {
    let raw: Partial<AliveFile> = {};
    try {
      raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<AliveFile>;
    } catch {
      // A first start, or a damaged file: start clean.
    }
    const records = (Array.isArray(raw.records) ? raw.records : []).map(cleanDowntime).filter((r): r is DowntimeRecord => !!r).slice(-KEEP);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const now = this.clock.now();
    const found = detectDowntime({ lastAliveAt: num(raw.lastAliveAt), now, bootAt: now - this.clock.uptimeSec() * 1000, goodbyeAt: num(raw.goodbyeAt) });
    this.state = { records: found ? [...records, found].slice(-KEEP) : records };
    await this.write(now);
    this.timer = setInterval(() => void this.write(this.clock.now()), BEAT_MS);
    this.timer.unref?.();
    return found;
  }

  /** Stops the beat and notes that the app closed on purpose (so the next start says "closed", not "unknown"). */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.state.goodbyeAt = this.clock.now();
    await this.write(this.state.goodbyeAt);
  }

  /** The newest record, if any. */
  latest(): DowntimeRecord | undefined {
    return this.state.records[this.state.records.length - 1];
  }

  /**
   * The records of the last days, newest first (the morning data: what did not run last night).
   *
   * @param days - How far back (default 2).
   */
  recent(days = 2): DowntimeRecord[] {
    return recentDowntime(this.state.records, this.clock.now(), days);
  }

  private async write(at: number): Promise<void> {
    this.state.lastAliveAt = at;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = uniqueTmp(this.file);
      await writeFile(tmp, JSON.stringify(this.state));
      await replaceFile(tmp, this.file);
    } catch {
      // The disk is full or read-only: the next beat tries again; downtime detection just gets older data.
    }
  }
}
