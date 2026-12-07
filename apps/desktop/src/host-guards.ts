/**
 * Small guards between the window and server processes (security review, 2026-12-07): the request log gate and the
 * check of an update installer the server process asks the window to run. No Electron import.
 */
import { lstat, realpath } from "node:fs/promises";
import { posix, win32 } from "node:path";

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

/** Why the window process refused to run an installer the server process named (shown on the Updates screen). */
export type InstallerRejectReason = "not-a-path" | "relative" | "network" | "outside" | "bad-name" | "missing" | "link";

/** The answer of {@link checkUpdaterInstaller}: allowed, or refused with the reason. */
export type InstallerCheck = { ok: true } | { ok: false; reason: InstallerRejectReason };

/** The installer kinds the updater downloads (updates.ts `installerFor`). */
const INSTALLER_NAME = /\.(exe|dmg|AppImage|deb)$/i;
/** The folder name inside the temp folder (updates.ts `installerPath`). */
const INSTALLER_FOLDER = "kesher-installer";

const refuse = (reason: InstallerRejectReason): InstallerCheck => ({ ok: false, reason });

/**
 * Whether a folder is a data drive's installer folder (data-drive.ts `layoutFor` + updates.ts `installerPath`). On
 * Windows only `<letter>:\KesherAI-data\installers\kesher-installer`, at the root of a local drive; elsewhere the data
 * drive is mounted anywhere, so the folder's own three names must end the path.
 *
 * @param dir - A resolved folder path.
 * @param platform - The system the path belongs to.
 */
function isDataDriveInstallerDir(dir: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return /^[A-Za-z]:\\KesherAI-data\\installers\\kesher-installer$/i.test(dir);
  return /\/KesherAI-data\/installers\/kesher-installer$/.test(dir);
}

/**
 * Whether an installer the server process asks the window process to run is one the updater downloaded (no file
 * access): a file directly inside `<temp folder>/kesher-installer`, or directly inside the data drive's installer
 * folder (updates.ts `installerPath`), with an installer's name. Network and device paths (`\\server\…`, `\\?\…`),
 * `..` steps out of the folder, alternate data streams (`Setup.exe:x`) and names that are not installers are refused.
 *
 * @param file - The path the server process sent.
 * @param tempDir - The system temp folder (the one that holds `kesher-installer` when the data folder is on the system drive).
 * @param platform - The system the path belongs to (tests check Windows paths on any system).
 * @returns Allowed, or the reason it is refused.
 */
export function checkUpdaterInstaller(file: unknown, tempDir: string, platform: NodeJS.Platform = process.platform): InstallerCheck {
  if (typeof file !== "string" || !file || file.includes("\0")) return refuse("not-a-path");
  const p = platform === "win32" ? win32 : posix;
  if (platform === "win32") {
    // `\\server\share\…` (another computer) and `\\?\…` / `\\.\…` (device paths, which skip Windows' own path checks).
    if (/^[\\/]{2}/.test(file)) return refuse("network");
    if (!/^[A-Za-z]:[\\/]/.test(file)) return refuse("relative");
  } else if (!p.isAbsolute(file)) return refuse("relative");
  const full = p.resolve(file);
  const dir = p.dirname(full);
  // Windows and macOS do not tell letter case apart in file names; Linux does.
  const same = (a: string, b: string) => (platform === "win32" || platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(dir, p.resolve(tempDir, INSTALLER_FOLDER)) && !isDataDriveInstallerDir(dir, platform)) return refuse("outside");
  const name = p.basename(full);
  if (!INSTALLER_NAME.test(name) || /[:*?"<>|]/.test(name)) return refuse("bad-name");
  return { ok: true };
}

/**
 * Whether a path is an updater installer: {@link checkUpdaterInstaller} as a yes or no.
 *
 * @param file - The path the server process sent.
 * @param tempDir - The system temp folder.
 * @param platform - The system the path belongs to.
 */
export function isUpdaterInstaller(file: unknown, tempDir: string, platform: NodeJS.Platform = process.platform): boolean {
  return checkUpdaterInstaller(file, tempDir, platform).ok;
}

/** The two file calls {@link checkInstallerFile} makes (tests give fakes). */
export interface InstallerFs {
  lstat(path: string): Promise<{ isFile(): boolean; isSymbolicLink(): boolean }>;
  realpath(path: string): Promise<string>;
}

/**
 * {@link checkUpdaterInstaller}, then the file itself: it must exist, be a plain file and not a link, and its real
 * place (after every symlink or junction on the way) must pass the same check, so a link inside the installer folder
 * cannot make the window run a program from elsewhere.
 *
 * @param file - The path the server process sent.
 * @param tempDir - The system temp folder.
 * @param platform - The system the path belongs to.
 * @param fs - The file calls (the real ones by default).
 * @returns Allowed, or the reason it is refused.
 */
export async function checkInstallerFile(file: unknown, tempDir: string, platform: NodeJS.Platform = process.platform, fs: InstallerFs = { lstat, realpath }): Promise<InstallerCheck> {
  const named = checkUpdaterInstaller(file, tempDir, platform);
  if (!named.ok) return named;
  const path = file as string;
  const st = await fs.lstat(path).catch(() => undefined);
  if (!st) return refuse("missing");
  if (st.isSymbolicLink() || !st.isFile()) return refuse("link");
  // Both sides are made real, so a temp folder given in its short form (Windows 8.3 names) still matches.
  const real = await fs.realpath(path).catch(() => undefined);
  const realTemp = await fs.realpath(tempDir).catch(() => tempDir);
  if (!real || !checkUpdaterInstaller(real, realTemp, platform).ok) return refuse("link");
  return { ok: true };
}

/**
 * The Updates screen's text for a refused installer, Hebrew then English, with the real reason. Only the file's name is
 * shown, never its folder (it holds the Windows user name).
 *
 * @param reason - Why it was refused.
 * @param file - The path the server process sent.
 */
export function installerRejectText(reason: InstallerRejectReason, file: unknown): string {
  const name = typeof file === "string" ? (file.split(/[\\/]/).pop() ?? "").slice(0, 80) : "";
  const why: Record<InstallerRejectReason, [string, string]> = {
    "not-a-path": ["השרת לא שלח נתיב תקין לקובץ ההתקנה", "the server did not send a valid installer path"],
    relative: ["נתיב קובץ ההתקנה אינו נתיב מלא", "the installer's path is not a full path"],
    network: ["קובץ ההתקנה נמצא בכונן רשת או בנתיב התקן, ומתקינים רק מכונן מקומי", "the installer is on a network share or device path; only a local drive is allowed"],
    outside: [
      `הקובץ ${name} אינו בתיקיית ההורדות של העדכונים (kesher-installer בתיקייה הזמנית, או KesherAI-data\\installers בכונן הנתונים)`,
      `${name} is not in the updates download folder (kesher-installer in the temp folder, or KesherAI-data\\installers on the data drive)`,
    ],
    "bad-name": [`השם ${name} אינו של קובץ התקנה (exe, dmg, AppImage, deb)`, `${name} is not an installer's name (exe, dmg, AppImage, deb)`],
    missing: ["קובץ ההתקנה לא נמצא (אולי נמחק בניקוי התיקייה); נסה שוב", "the installer file is missing (perhaps removed by the folder cleanup); try again"],
    link: ["קובץ ההתקנה או התיקייה שלו הם קישור (symlink או junction) למקום אחר, לכן הוא לא הופעל", "the installer or its folder is a link (symlink or junction) to another place, so it was not run"],
  };
  const [he, en] = why[reason];
  return `העדכון לא הותקן: ${he}. / The update was not installed: ${en}.`;
}
