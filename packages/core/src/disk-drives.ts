/**
 * PC Health's disk manager: more than one drive.
 *
 * The first scan root was only the system drive (`C:\`, or the home folder on macOS / Linux). This lists the other
 * places worth a scan of their own (`D:\`, `E:\`, `/Volumes/X`, `/media/user/X`, `/mnt/X`) and keeps one index per
 * drive. Pure parts (key, environment, list from a probe) so they are tested without a real disk.
 */
import { readdir, stat } from "node:fs/promises";
import { posix } from "node:path";
import { mountedVolumeRoot } from "./disk-fix.js";
import { loadIndex, type DiskIndex } from "./disk-index.js";
import type { DiskEnv } from "./disk-rules.js";

/** One drive the manager can scan. */
export interface DriveInfo {
  /** The scan root (`D:\`, `/Volumes/Data`). */
  root: string;
  /** A short file-name-safe key for its index (`d`, `volumes-data`); `""` is the system drive (the original index file). */
  key: string;
  /** The system drive (the one the rules about Windows, Program Files and the home folder belong to). */
  system: boolean;
  /** A short name for the screen. */
  label: string;
}

/** What the listing needs from the computer (tests give their own). */
export interface DriveProbe {
  exists(path: string): Promise<boolean>;
  /** The names inside a folder (empty when it cannot be read). */
  list(dir: string): Promise<string[]>;
}

/** A file-name-safe key for a drive root: letters, digits and dashes only. */
export function driveKey(root: string, e: DiskEnv): string {
  if (root === e.drive) return "";
  const k = root.replace(/[:\\/]+/g, "-").replace(/[^A-Za-z0-9-]/g, "").replace(/^-+|-+$/g, "").toLowerCase();
  return k.slice(0, 40) || "drive";
}

/** The environment for scanning another drive: the same places, with that drive as the root the guard protects. */
export function envForDrive(e: DiskEnv, root: string): DiskEnv {
  return root === e.drive ? e : { ...e, drive: root };
}

/**
 * Every drive that can be scanned: the system one first, then the other Windows letters that exist, or the mounted
 * volumes on macOS (`/Volumes`) and Linux (`/media/<user>`, `/run/media/<user>`, `/mnt`). The home folder is the
 * system drive's scan root there (the rules are about the person's own files).
 */
export async function listDrives(e: DiskEnv, probe: DriveProbe, user = posix.basename(e.home)): Promise<DriveInfo[]> {
  const out: DriveInfo[] = [{ root: e.drive, key: "", system: true, label: e.plat === "win32" ? e.drive.replace(/\\$/, "") : posix.basename(e.drive) || "~" }];
  if (e.plat === "win32") {
    const sys = e.drive.toUpperCase();
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").filter((l) => `${l}:\\` !== sys && l > "B");
    const found = await Promise.all(letters.map(async (l) => ((await probe.exists(`${l}:\\`)) ? `${l}:\\` : undefined)));
    for (const r of found) if (r) out.push({ root: r, key: driveKey(r, e), system: false, label: r.slice(0, 2) });
    return out;
  }
  const parents = e.plat === "darwin" ? ["/Volumes"] : [`/media/${user}`, `/run/media/${user}`, "/mnt"];
  for (const parent of parents) {
    for (const name of (await probe.list(parent)).sort()) {
      if (!name || name.startsWith(".") || /[\\/\0]/.test(name)) continue;
      const root = posix.join(parent, name);
      // macOS lists the boot volume as a link in /Volumes; the home folder already covers it.
      if (e.plat === "darwin" && name === "Macintosh HD") continue;
      if (out.some((d) => d.root === root)) continue;
      out.push({ root, key: driveKey(root, e), system: false, label: name.slice(0, 24) });
    }
  }
  return out;
}

/**
 * The system drive and every listed drive that holds one of these folders (where KesherAI keeps its data and task
 * folders), in the list's order. Links that lead to another drive are not followed.
 *
 * @param drives - From {@link listDrives}.
 * @param dirs - Full paths of folders; unset ones are skipped.
 * @param e - The places of this computer.
 */
export function drivesHolding(drives: DriveInfo[], dirs: Array<string | undefined>, e: Pick<DiskEnv, "plat" | "home">): DriveInfo[] {
  const roots = dirs.flatMap((dir) => {
    if (!dir) return [];
    if (e.plat === "win32") return [`${dir.slice(0, 2)}\\`.toUpperCase()];
    // A file inside the folder, so a volume's own root counts as on that volume.
    return mountedVolumeRoot(posix.join(dir, "_"), e) ?? [];
  });
  return drives.filter((d) => d.system || roots.includes(e.plat === "win32" ? d.root.toUpperCase() : d.root));
}

/**
 * Finds a listed drive by the root a request sent. Only a root from the list is accepted, never a free path.
 *
 * @returns The drive, or `undefined` when the root is not one of the listed drives.
 */
export function pickDrive(drives: DriveInfo[], root: unknown): DriveInfo | undefined {
  if (root === undefined || root === null || root === "") return drives.find((d) => d.system);
  const want = String(root).replace(/\//g, "\\").toLowerCase();
  return drives.find((d) => d.root.replace(/\//g, "\\").toLowerCase() === want || d.key === String(root).toLowerCase());
}

/** The file name of one drive's index (the system drive keeps `disk-index.json`). */
export const driveIndexName = (key: string) => (key ? `disk-index-${key}.json` : "disk-index.json");


/**
 * The cached index of a drive for callers outside the routes (the chat tools): the system drive when `drive` is empty,
 * otherwise only a drive from the real list.
 */
export async function loadIndexFor(dataRoot: string, drive: string | undefined, e: DiskEnv): Promise<DiskIndex | undefined> {
  const d = pickDrive(await listDrives(e, { exists: (p) => stat(p).then(() => true, () => false), list: (p) => readdir(p).catch(() => [] as string[]) }), drive);
  return d ? loadIndex(dataRoot, d.key) : undefined;
}
