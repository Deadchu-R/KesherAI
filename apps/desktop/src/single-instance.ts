/**
 * One KesherAI per profile. The lock itself is Electron's (`app.requestSingleInstanceLock`); this file holds the
 * decisions around it, so they can be tested without Electron:
 * - a copy started by a relaunch or by the installer may reach the lock while the old process is still closing, so it
 *   waits a little for it instead of giving way (it used to quit, and the app was gone after an update);
 * - a copy started in the background (Windows autostart, `--headless`) while a copy runs must not pop up its window.
 */

/** Arguments that mark a start made by our own relaunch or by the installer (the old copy may still be closing). */
const RELAUNCH_MARKS = ["--relaunched", "--updated", "--force-run"];

/** @param argv - The process arguments. @returns Whether this start follows a relaunch or an install. */
export function isRelaunchStart(argv: readonly string[]): boolean {
  return argv.some((a) => RELAUNCH_MARKS.some((m) => a === m || a.startsWith(`${m}=`)));
}

/** @param argv - The arguments of a second start. @returns Whether it is a background start (autostart, server mode). */
export function isBackgroundStart(argv: readonly string[]): boolean {
  return argv.includes("--headless") || argv.includes("--server");
}

/**
 * The arguments for `app.relaunch`: the current ones with the relaunch mark (once), so the new copy knows to wait for
 * the lock of the copy that is closing.
 *
 * @param argv - `process.argv`.
 * @returns Arguments without the program path, ending with `--relaunched`.
 */
export function relaunchArgs(argv: readonly string[]): string[] {
  const rest = argv.slice(1).filter((a) => !a.startsWith("--updated") && a !== "--relaunched");
  return [...rest, "--relaunched"];
}

/** What {@link takeLock} needs from the outside (Electron and the clock in production, fakes in tests). */
export interface LockDeps {
  /** Tries the lock once (`app.requestSingleInstanceLock`). */
  tryLock: () => boolean;
  /** Waits for `ms` milliseconds. */
  sleep: (ms: number) => Promise<void>;
}

/**
 * Takes the single-instance lock. A normal start tries once. A start after a relaunch or an install tries again every
 * `stepMs` for up to `waitMs` (the old process releases it when it exits).
 *
 * @param deps - The lock and the clock.
 * @param relaunch - Whether this start follows a relaunch or an install.
 * @param waitMs - How long a relaunch start waits in all (default 15 s).
 * @param stepMs - The pause between tries (default 500 ms).
 * @returns Whether this copy holds the lock (false: another copy runs, this one should quit).
 */
export async function takeLock(deps: LockDeps, relaunch: boolean, waitMs = 15_000, stepMs = 500): Promise<boolean> {
  if (deps.tryLock()) return true;
  if (!relaunch) return false;
  for (let waited = 0; waited < waitMs; waited += stepMs) {
    await deps.sleep(stepMs);
    if (deps.tryLock()) return true;
  }
  return false;
}
