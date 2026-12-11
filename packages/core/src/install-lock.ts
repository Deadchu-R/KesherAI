import { open, readFile, rm } from "node:fs/promises";

/**
 * The installer's process mutex (X-25 installer watchdog): a small file in KesherAI's data folder that says "an
 * installer runs". The in-memory lock of one server process (updates.ts `installLocked`) did not cover a second
 * process: a server restarted by the supervisor, or the window and the server process each holding an updater, could
 * start a second installer beside the first. The file is made with an exclusive create, so of two processes that try
 * at the same moment only one wins.
 *
 * The file never blocks for good: it is stale once the version it was meant to bring runs, once the process that wrote
 * it is gone and the grace is over (the installer ended and the app came back on the old version), or after the full
 * lock time whatever happened.
 */

/** What the lock file holds. */
export interface InstallLockRecord {
  /** The process that started the installer. */
  pid: number;
  /** When the installer was started (ms). */
  startedAt: number;
  /** The version that was running. */
  from: string;
  /** The version the installer was meant to bring ("" when unknown). */
  to: string;
}

/** What {@link installLockStale} needs to know about now. */
export interface LockNow {
  /** The time now (ms). */
  now: number;
  /** The version that runs now. */
  running: string;
  /** Whether a process id is still alive. */
  alive: (pid: number) => boolean;
  /** How long a lock holds at most (ms). */
  lockMs: number;
  /** How long after the start a lock of a process that is gone still holds (ms): the installer may still run. */
  graceMs: number;
}

/**
 * Whether a lock record no longer blocks a new install.
 *
 * @param r - The record read from the file (undefined or broken: stale).
 * @param n - The time now, the running version, a liveness check and the two time limits.
 * @returns True when a new install may take the lock.
 */
export function installLockStale(r: InstallLockRecord | undefined, n: LockNow): boolean {
  if (!r || typeof r.startedAt !== "number" || typeof r.pid !== "number") return true;
  const age = n.now - r.startedAt;
  if (age < 0 || age >= n.lockMs) return true;
  // The new version runs: the install worked.
  if (r.to && r.to === n.running) return true;
  // The process that started it is gone (the installer closed the app) and the old version runs again after the grace.
  return !n.alive(r.pid) && age >= n.graceMs;
}

/**
 * Whether a process id is alive (signal 0 only asks).
 *
 * @param pid - The process id.
 * @returns True when the process exists.
 */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Reads the lock file.
 *
 * @param file - The lock file.
 * @returns The record, or undefined when there is none or it cannot be read.
 */
export async function readInstallLock(file: string): Promise<InstallLockRecord | undefined> {
  try {
    const r = JSON.parse(await readFile(file, "utf8")) as InstallLockRecord;
    return r && typeof r === "object" ? r : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Takes the lock: writes the record with an exclusive create. A stale lock is removed first.
 *
 * @param file - The lock file.
 * @param rec - What to write.
 * @param n - See {@link installLockStale}.
 * @returns The record that blocks (another install runs), or undefined when the lock was taken.
 */
export async function acquireInstallLock(file: string, rec: InstallLockRecord, n: LockNow): Promise<InstallLockRecord | undefined> {
  for (let i = 0; i < 2; i++) {
    try {
      const h = await open(file, "wx");
      try {
        await h.writeFile(JSON.stringify(rec));
      } finally {
        await h.close();
      }
      return undefined;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const held = await readInstallLock(file);
      if (!installLockStale(held, n)) return held;
      await rm(file, { force: true });
    }
  }
  // Someone took it again between the remove and the create.
  return (await readInstallLock(file)) ?? rec;
}

/**
 * Whether the lock blocks a new install now (a stale lock is removed).
 *
 * @param file - The lock file.
 * @param n - See {@link installLockStale}.
 * @returns The blocking record, or undefined.
 */
export async function installLockHeld(file: string, n: LockNow): Promise<InstallLockRecord | undefined> {
  const r = await readInstallLock(file);
  if (!r) return undefined;
  if (!installLockStale(r, n)) return r;
  await rm(file, { force: true }).catch(() => undefined);
  return undefined;
}

/**
 * Frees the lock, but only when this process holds it (the record's pid and start match).
 *
 * @param file - The lock file.
 * @param startedAt - The start this process wrote.
 */
export async function releaseInstallLock(file: string, startedAt: number): Promise<void> {
  const r = await readInstallLock(file);
  if (r && (r.pid !== process.pid || r.startedAt !== startedAt)) return;
  await rm(file, { force: true }).catch(() => undefined);
}
