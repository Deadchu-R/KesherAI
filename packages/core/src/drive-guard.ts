/**
 * The low-space guard for agents: when the system drive is almost full the task inbox, its routines and self-work do
 * not start new tasks (a run copies the project and installs its packages; on a full drive every check fails and
 * Windows itself gets unstable: drive C reached 0 GB on the PC, 2026-12). Running tasks finish.
 *
 * The guard has a hysteresis: it pauses below {@link PAUSE_BELOW} and resumes only above {@link RESUME_ABOVE}, so a
 * drive hovering at the line does not flip the agents on and off.
 */
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fromHe } from "./ui-lang.js";

/** Below this much free space on the system drive no new agent task starts. */
export const PAUSE_BELOW = 20 * 1024 ** 3;
/** The agents start again once the free space is above this. */
export const RESUME_ABOVE = 30 * 1024 ** 3;

/** The note a waiting task shows while the drive is too full (the inbox's text, Hebrew and English). */
export const LOW_SPACE_NOTE = "The drive is almost full: agents are paused. / הדיסק כמעט מלא: הסוכנים בהשהיה.";

/** The phone notice when the agents pause (one per pause), in the language chosen when it is sent. */
export function lowSpaceNotice(freeBytes: number): { title: string; body: string } {
  const gb = (freeBytes / 1024 ** 3).toFixed(1);
  return {
    title: fromHe("הדיסק כמעט מלא — הסוכנים הושהו", "The drive is almost full — agents paused"),
    body: fromHe(`נשארו ${gb} GB פנויים.`, `${gb} GB free.`),
  };
}

/** The phone notice when they resume, in the language chosen when it is sent. */
export function resumedNotice(freeBytes: number): { title: string; body: string } {
  const gb = (freeBytes / 1024 ** 3).toFixed(1);
  return {
    title: fromHe("יש שוב מקום בדיסק — הסוכנים חזרו לעבוד", "Space is back — agents resumed"),
    body: fromHe(`נשארו ${gb} GB פנויים.`, `${gb} GB free.`),
  };
}

/** The guard's state: paused or not, with the hysteresis. */
export class DriveGuard {
  private isPaused = false;
  private free: number | undefined;

  /**
   * @param pauseBelow - Pause under this many free bytes.
   * @param resumeAbove - Resume over this many free bytes.
   */
  constructor(private readonly pauseBelow = PAUSE_BELOW, private readonly resumeAbove = RESUME_ABOVE) {}

  /** Whether new agent tasks must wait. */
  get paused(): boolean {
    return this.isPaused;
  }

  /** The last free space read, in bytes. */
  get freeBytes(): number | undefined {
    return this.free;
  }

  /**
   * Feeds one reading of the free space.
   *
   * @param freeBytes - The free bytes on the system drive; undefined (it could not be read) changes nothing.
   * @returns `changed`: true only when this reading paused or resumed the agents (send the notice then).
   */
  update(freeBytes: number | undefined): { paused: boolean; changed: boolean } {
    if (freeBytes === undefined || !Number.isFinite(freeBytes)) return { paused: this.isPaused, changed: false };
    this.free = freeBytes;
    const was = this.isPaused;
    if (!was && freeBytes < this.pauseBelow) this.isPaused = true;
    else if (was && freeBytes > this.resumeAbove) this.isPaused = false;
    return { paused: this.isPaused, changed: was !== this.isPaused };
  }
}

/** The free bytes of the drive that holds a folder, or undefined when it cannot be read. */
export async function freeBytesOf(dir: string): Promise<number | undefined> {
  const s = await statfs(dir).catch(() => undefined);
  return s ? s.bavail * s.bsize : undefined;
}

/**
 * Starts watching the system drive every minute (the first reading at once).
 *
 * @param guard - The guard the readings go to.
 * @param onChange - Called when the agents pause or resume (the phone notice).
 * @param dir - A folder on the system drive (default: the temp folder).
 * @returns Stops the watch.
 */
export function watchDrive(guard: DriveGuard, onChange: (paused: boolean, freeBytes: number) => void, dir = tmpdir()): () => void {
  const read = async () => {
    const r = guard.update(await freeBytesOf(dir));
    if (r.changed) onChange(r.paused, guard.freeBytes ?? 0);
  };
  void read();
  const t = setInterval(() => void read(), 60_000);
  t.unref?.();
  return () => clearInterval(t);
}
