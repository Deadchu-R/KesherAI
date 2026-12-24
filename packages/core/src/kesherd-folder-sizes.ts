/** Folder sizes counted by kesherd (docs/KESHERD.md), for PC Health's walks. */
import { askKesherdFor } from "./kesherd-port.js";
import type { KesherServices } from "./services.js";

/** What kesherd answers for a list of folders: bytes for each, `null` for one the app must walk itself. */
export type FolderSizes = Array<number | null> | undefined;

/**
 * Asks kesherd for the bytes under each folder.
 *
 * @param path - The kesherd route.
 * @param dirs - The folders with their limits.
 * @param s - The services (settings, data folder, the desktop app's kesherd).
 * @param timeoutMs - How long to wait.
 * @returns The sizes in the order asked; undefined when the app must walk them all itself.
 */
export async function folderSizesFromKesherd(path: string, dirs: object[], s: Pick<KesherServices, "config" | "paths" | "kesherd">, timeoutMs: number): Promise<FolderSizes> {
  const text = await askKesherdFor(path, s, undefined, { method: "POST", body: { dirs } }, timeoutMs);
  if (text === undefined) return undefined;
  try {
    const { sizes } = JSON.parse(text) as { sizes?: unknown };
    return Array.isArray(sizes) && sizes.length === dirs.length && sizes.every((b) => b === null || typeof b === "number") ? (sizes as FolderSizes) : undefined;
  } catch {
    return undefined;
  }
}
