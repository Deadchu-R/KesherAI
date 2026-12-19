/**
 * Where a model download that failed its hash check is put aside: a `.quarantine` folder inside the models folder it
 * was going to (the download folder, or the heavy-data drive's `models`), so the move is a rename on the same drive.
 * Other downloads (an engine's archive) have none and are deleted as before.
 */
import { join, normalize, sep } from "node:path";
import { pruneQuarantine } from "@kesher/downloads";

/** The quarantine folder's name inside a models folder. */
export const QUARANTINE_DIR = ".quarantine";

/** The models folders downloads go to. */
function roots(modelsDir: string, heavyDir?: string): string[] {
  return [modelsDir, ...(heavyDir ? [join(heavyDir, "models")] : [])].map((r) => normalize(r));
}

/**
 * The quarantine folder for a download's destination.
 *
 * @param dest - The file's final path.
 * @param modelsDir - KesherAI's download folder.
 * @param heavyDir - The heavy-data folder, when one is set.
 * @returns `<models folder>/.quarantine`, or undefined when `dest` is not under one.
 */
export function quarantineDirFor(dest: string, modelsDir: string, heavyDir?: string): string | undefined {
  const d = normalize(dest);
  // The longest root first: a heavy folder inside the download folder picks the nearer one.
  const root = roots(modelsDir, heavyDir).sort((a, b) => b.length - a.length).find((r) => d.startsWith(r + sep));
  return root ? join(root, QUARANTINE_DIR) : undefined;
}

/**
 * Removes quarantined downloads older than 7 days in every models folder (at start).
 *
 * @param modelsDir - KesherAI's download folder.
 * @param heavyDir - The heavy-data folder, when one is set.
 * @returns How many files were removed.
 */
export async function pruneDownloadQuarantine(modelsDir: string, heavyDir?: string): Promise<number> {
  let n = 0;
  for (const r of roots(modelsDir, heavyDir)) n += await pruneQuarantine(join(r, QUARANTINE_DIR)).catch(() => 0);
  return n;
}
