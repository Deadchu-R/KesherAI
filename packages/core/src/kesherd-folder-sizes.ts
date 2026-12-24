/** Folder sizes counted by kesherd (docs/KESHERD.md), for PC Health's and the data drive's walks. */
import { treeBytes } from "./data-drive.js";
import { folderBytes } from "./pc-games.js";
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

/**
 * {@link treeBytes} of each folder: counted by kesherd when it can, else (and for a folder it leaves out) here, one
 * after the other.
 *
 * @param paths - Full paths.
 * @param s - The services.
 * @returns The bytes, in the order asked.
 */
export async function treeSizes(paths: string[], s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<number[]> {
  // 100,000 entries is treeBytes' own cap: a walk that meets it comes back null and is walked here.
  const there = paths.length ? await folderSizesFromKesherd("/api/pc-health/sizes", paths.map((path) => ({ path, maxEntries: 100_000, maxMs: 4500 })), s, 6000) : undefined;
  const sizes: number[] = [];
  for (const [i, path] of paths.entries()) sizes.push(there?.[i] ?? (await treeBytes(path)));
  return sizes;
}

/**
 * The Xbox games' folder sizes of pc-games.ts, as {@link treeSizes}: kesherd first, else {@link folderBytes} here.
 *
 * @param paths - Full paths.
 * @param s - The services.
 * @returns The bytes, in the order asked.
 */
export async function gameSizes(paths: string[], s: Pick<KesherServices, "config" | "paths" | "kesherd">): Promise<number[]> {
  // folderBytes stops after 200,000 files; a walk that meets 200,000 entries comes back null and is walked here.
  const there = paths.length ? await folderSizesFromKesherd("/api/pc-health/sizes", paths.map((path) => ({ path, maxEntries: 200_000, maxMs: 4500 })), s, 6000) : undefined;
  const sizes: number[] = [];
  for (const [i, path] of paths.entries()) sizes.push(there?.[i] ?? (await folderBytes(path)));
  return sizes;
}
