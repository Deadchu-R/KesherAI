/**
 * When the coding checkpoints' cleanup (checkpoints.ts `cleanup`) runs: heavy on the drive (deletions and git repack),
 * so not right after a start, at most once a day also across restarts (the last start is kept on disk), never while the
 * task inbox is paused, and not while the remover has drive trouble (remove-folder.ts `driveStopped`).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { driveStopped } from "./remove-folder.js";

/** How often it is looked at; also the wait after a start before the first look. */
export const TIDY_TICK_MS = 3600_000;
const DAY_MS = 24 * 3600_000;

/** What the schedule reads and runs. */
export interface CheckpointTidyDeps {
  /** Where the time of the last cleanup is kept. */
  stamp: string;
  /** `taskInbox` settings, read at each look. */
  settings: () => { paused?: boolean; worktreeCleanup?: boolean };
  /** The cleanup; `repack` is asked before each repack, so a change during a long run counts. */
  cleanup: (repack: () => boolean) => Promise<unknown>;
  now?: () => number;
}

/** One look: runs the cleanup when it is due and allowed. @returns Whether it ran. */
export async function tidyCheckpointsIfDue(d: CheckpointTidyDeps): Promise<boolean> {
  if (d.settings().paused || driveStopped()) return false;
  const now = (d.now ?? Date.now)();
  const last = await readFile(d.stamp, "utf8").then(Number, () => 0);
  // A time in the future (the clock moved back) does not hold the cleanup off.
  if (last <= now && now - last < DAY_MS) return false;
  // Written before the run: a run cut off by a crash or a restart does not start again at once.
  await mkdir(dirname(d.stamp), { recursive: true });
  await writeFile(d.stamp, String(now));
  await d.cleanup(() => d.settings().worktreeCleanup !== false && !d.settings().paused && !driveStopped());
  return true;
}

/** Looks every hour, the first time an hour after the start. */
export function startCheckpointTidy(d: CheckpointTidyDeps): void {
  setInterval(() => void tidyCheckpointsIfDue(d).catch(() => undefined), TIDY_TICK_MS).unref();
}
