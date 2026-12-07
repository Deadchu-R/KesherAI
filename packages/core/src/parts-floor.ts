import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { raisedFloor } from "./parts-manifest.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";

/**
 * The anti-rollback floor of "updates in parts": the highest manifest version this app ever accepted
 * (`parts-floor.json` in KesherAI's data folder). {@link vetManifest} refuses a signed manifest older than it, so a
 * replayed old release cannot step the app back, even after the installer itself was rolled back.
 */

const VERSION = /^\d+\.\d+\.\d+$/;

/** @returns The path of the floor file inside KesherAI's data folder. */
export const floorFile = (root: string): string => join(root, "parts-floor.json");

/**
 * Reads the floor.
 *
 * @param root - KesherAI's data folder.
 * @returns The version, or undefined when none was kept or the file is not a plain version.
 */
export async function readPartsFloor(root: string): Promise<string | undefined> {
  try {
    const v = (JSON.parse(await readFile(floorFile(root), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && VERSION.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Raises the floor to an accepted manifest's version (never lowers it). The write is a temporary file renamed over the
 * old one, so a crash leaves the old floor, never a broken file.
 *
 * @param root - KesherAI's data folder.
 * @param accepted - The version of the manifest just accepted.
 * @returns The floor now kept.
 */
export async function rememberPartsFloor(root: string, accepted: string): Promise<string> {
  if (!VERSION.test(accepted)) throw new Error("not a version");
  const now = raisedFloor(await readPartsFloor(root), accepted);
  const file = floorFile(root);
  await mkdir(dirname(file), { recursive: true });
  const tmp = uniqueTmp(file);
  await writeFile(tmp, JSON.stringify({ version: now }), { mode: 0o600 });
  await replaceFile(tmp, file);
  return now;
}
