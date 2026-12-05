/**
 * Keeps Kesher Companion running across KesherAI's own in-app update (Roee 1.12). The installer closes every
 * KesherAI.exe, the Companion too, so before the installer starts the app notes "the Companion was running"
 * (`companion-restart.json` in the data folder); the new KesherAI, when it starts, sees the note and starts the
 * Companion again from the new files. Nothing is started when the Companion was not running (it is the user's
 * choice), and a note older than an hour is dropped. No Electron here, so it is tested on its own.
 */
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A note older than this is stale (the update did not finish, or the app was off for a long time). */
export const MARK_MAX_AGE_MS = 60 * 60_000;

/** What the functions need from the computer (tests give their own). */
export interface RestartDeps {
  /** Whether a process with this id runs. */
  alive: (pid: number) => boolean;
  /** Starts the Companion (its launcher script) with no window. */
  launch: () => void;
  now?: () => number;
}

/** Whether a process runs (signal 0 only asks; a process owned by someone else counts as running). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether the Companion runs now: the process id in the `companion.json` it keeps in the data folder. */
async function companionRunning(root: string, alive: RestartDeps["alive"]): Promise<boolean> {
  try {
    const pid = (JSON.parse(await readFile(join(root, "companion.json"), "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && alive(pid);
  } catch {
    return false;
  }
}

/**
 * Called just before an update's installer starts: notes that the Companion runs, so the new KesherAI starts it again.
 *
 * @param root - KesherAI's data folder.
 * @param d - The computer's part.
 * @returns Whether a note was written (the Companion was running).
 */
export async function markCompanionForRestart(root: string, d: Pick<RestartDeps, "alive" | "now">): Promise<boolean> {
  if (!(await companionRunning(root, d.alive))) return false;
  await writeFile(join(root, "companion-restart.json"), JSON.stringify({ at: (d.now ?? Date.now)() })).catch(() => undefined);
  return true;
}

/**
 * Called when KesherAI has started: if a fresh note says the Companion ran before the update and it is not running
 * now, starts it. The note is always removed.
 *
 * @param root - KesherAI's data folder.
 * @param d - The computer's part.
 * @returns Whether the Companion was started.
 */
export async function restartCompanionIfMarked(root: string, d: RestartDeps): Promise<boolean> {
  const file = join(root, "companion-restart.json");
  let at = 0;
  try {
    at = Number((JSON.parse(await readFile(file, "utf8")) as { at?: unknown }).at);
  } catch {
    return false;
  }
  await rm(file, { force: true });
  if (!Number.isFinite(at) || (d.now ?? Date.now)() - at > MARK_MAX_AGE_MS) return false;
  if (await companionRunning(root, d.alive)) return false;
  d.launch();
  return true;
}

/**
 * The Companion's launcher script in an installed copy, or undefined when there is none (a dev run, or not Windows).
 *
 * @param resources - The installed app's resources folder.
 */
export function companionLauncher(resources: string, platform = process.platform): string | undefined {
  const file = join(resources, "kesher-companion.vbs");
  return platform === "win32" && existsSync(file) ? file : undefined;
}
