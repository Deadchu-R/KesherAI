/**
 * Two small guards of the window and server processes (security review, 2026-12-07). No Electron import.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Decides which requests are written to the log: a path at most once per window. The remembered paths are capped, so a
 * caller that asks for endless different paths (the server is reachable from outside through the tunnel) cannot grow
 * the memory of the process without limit.
 */
export class RequestLogGate {
  private readonly seen = new Map<string, number>();

  /**
   * @param windowMs - How long a path stays quiet after it was logged.
   * @param maxPaths - The most paths remembered; the oldest are forgotten first.
   */
  constructor(private readonly windowMs = 30_000, private readonly maxPaths = 500) {}

  /**
   * @param path - The request's path.
   * @param now - The time (ms).
   * @returns True when this request should be logged.
   */
  shouldLog(path: string, now: number = Date.now()): boolean {
    const last = this.seen.get(path);
    if (last !== undefined && last >= now - this.windowMs) return false;
    this.seen.delete(path);
    this.seen.set(path, now);
    if (this.seen.size > this.maxPaths) {
      for (const k of this.seen.keys()) {
        if (this.seen.size <= this.maxPaths) break;
        this.seen.delete(k);
      }
    }
    return true;
  }

  /** How many paths are remembered (for tests). */
  get size(): number {
    return this.seen.size;
  }
}

/** The data drive's installer folder: `<drive>\KesherAI-data\installers\kesher-installer\<file>` (data-drive.ts). */
const DATA_DRIVE_INSTALLER = /[\\/]KesherAI-data[\\/]installers[\\/]kesher-installer[\\/][^\\/]+$/;

/**
 * Whether an installer the server process asks the window process to run is one the updater downloaded: a file inside
 * `<temp folder>/kesher-installer` or the data drive's installer folder (updates.ts `installerPath`), not any path the server names.
 *
 * @param file - The path the server process sent.
 * @param dataDir - The folder that holds `kesher-installer` (the system temp folder).
 * @returns True for a path inside the installer folder.
 */
export function isUpdaterInstaller(file: unknown, dataDir: string): boolean {
  if (typeof file !== "string" || !file || file.includes("\0") || !isAbsolute(file)) return false;
  const rel = relative(resolve(dataDir, "kesher-installer"), resolve(file));
  if (!!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return true;
  // The data drive's own installer folder (`<drive>\\KesherAI-data\\installers\\kesher-installer\\<file>`, data-drive.ts), used when the data folder is not on the system drive.
  return DATA_DRIVE_INSTALLER.test(resolve(file));
}
