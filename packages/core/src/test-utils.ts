import type { ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmRetry } from "./test-util.js";

/** Why a symlink test is skipped (shown in the test report). */
export const NO_SYMLINK = "symlinks need Developer Mode (or an administrator) on Windows";

let cached: Promise<boolean> | undefined;

/**
 * Whether this machine lets a test create a symlink. Windows without Developer Mode refuses with EPERM (or EACCES);
 * Linux, macOS and the Windows CI runner allow it. Probed once, in a temp folder that is removed again. Tests only.
 */
export function canSymlink(): Promise<boolean> {
  cached ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-symlink-probe-"));
    try {
      await writeFile(join(dir, "target"), "");
      await symlink(join(dir, "target"), join(dir, "link"));
      return true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") return false;
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  return cached;
}

/**
 * What a test's kesherd is started with, as the desktop app starts it: its own folder inside the app's data folder,
 * and, when requests name folders, the roots file that says which. Tests only.
 *
 * @param data - The app's data folder, the one the requests name.
 * @param roots - The folders the requests may read (never the data folder itself or one above it).
 * @returns The environment to add to kesherd's.
 */
export async function kesherdData(data: string, roots: readonly string[] = []): Promise<{ KESHERD_DATA_DIR: string }> {
  await mkdir(data, { recursive: true });
  if (roots.length) await writeFile(join(data, "kesherd-roots.json"), JSON.stringify({ roots }));
  return { KESHERD_DATA_DIR: join(data, "kesherd") };
}

const kesherds = new Set<ChildProcess>();

/**
 * Notes a test's kesherd, so that {@link removeAfterKesherd} can stop it first. Tests only.
 *
 * @param child - The process just spawned.
 * @returns The same process.
 */
export function kesherdChild(child: ChildProcess): ChildProcess {
  kesherds.add(child);
  child.once("exit", () => kesherds.delete(child));
  return child;
}

/**
 * Kills a test's kesherd and waits until it has exited. Until then Windows keeps its database open, and removing the
 * folder fails with EBUSY. Tests only.
 *
 * @param child - The process; one that already ended (or never started) is fine.
 */
export async function stopChild(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((done) => child.once("exit", () => done()));
  child.kill();
  await gone;
}

/**
 * Removes temp folders once every kesherd noted by {@link kesherdChild} has stopped. For a removal registered before
 * the kesherd's own cleanup: `t.after` hooks run in the order they were registered. Tests only.
 *
 * @param dirs - The folders to delete.
 */
export async function removeAfterKesherd(...dirs: string[]): Promise<void> {
  await Promise.all([...kesherds].map(stopChild));
  for (const dir of dirs) await rmRetry(dir);
}
