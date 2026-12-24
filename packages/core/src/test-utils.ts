import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
