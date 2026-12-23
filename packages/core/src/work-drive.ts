/** Which drive the task folders are on, for the low-space warning (routes/health.ts). */
import { stat } from "node:fs/promises";
import { dirname, parse, resolve } from "node:path";

/** A short name of a drive or folder for a note: `E:` on Windows, the path elsewhere. */
export function driveName(drive: string): string {
  return drive.replace(/(?<=.)[\\/]+$/, "");
}

/**
 * The drive that holds the work folders, when it is not the system drive: the drive root on Windows (`E:\`), the
 * folder itself elsewhere. A folder not made yet is taken by its nearest existing parent.
 *
 * @param dir - The work folders' folder; undefined: they are inside the projects.
 * @param system - The system drive (`C:\` or `/`).
 */
export async function otherWorkDrive(dir: string | undefined, system: string, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  if (!dir) return undefined;
  if (platform === "win32") {
    const root = /^[A-Za-z]:/.exec(dir)?.[0];
    return root && root.toUpperCase() !== system.slice(0, 2).toUpperCase() ? `${root.toUpperCase()}\\` : undefined;
  }
  let at = resolve(dir);
  for (;;) {
    const here = await stat(at).catch(() => undefined);
    if (here) return here.dev !== (await stat(system).then((s) => s.dev, () => here.dev)) ? at : undefined;
    if (parse(at).root === at) return undefined;
    at = dirname(at);
  }
}
