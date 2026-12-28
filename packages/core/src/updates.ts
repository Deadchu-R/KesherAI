import { fetchRetrying } from "@kesher/downloads";
import { lstat, mkdir, readFile, readdir, rm, statfs, writeFile } from "node:fs/promises";
import { fastDownload, redact } from "./fast-download.js";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { runTempJanitor } from "./temp-janitor.js";
import { dataLayout, systemTempDir } from "./data-drive.js";
import { compareVersions, expectedSha512, installSpaceError as sharedSpaceError, MIN_INSTALL_FREE, MIN_INSTALL_FREE_AFTER_CLEANUP } from "@kesher/shared/update-helpers";
import { feedName, keepForFeed, keepPrevious, parseFeed } from "./update-feed.js";
import { acquireInstallLock, installLockHeld, pidAlive, releaseInstallLock, type InstallLockRecord } from "./install-lock.js";
import { writeFileSafeSync } from "./replace-file.js";

const exec = promisify(execFile);

/** The running version. */
export interface VersionInfo {
  /** From the root package.json, e.g. `0.2.0`. */
  version: string;
  /** Short git commit, when running from a git checkout. */
  commit?: string;
  /** How this copy was installed: a git checkout can update itself. */
  install: "git" | "package";
}

/** Result of an update check. */
export interface UpdateCheck extends VersionInfo {
  /** Commits on GitHub that this copy does not have yet, newest first. */
  newCommits: Array<{ hash: string; subject: string }>;
  /** Version in the newest package.json on GitHub. */
  latestVersion?: string;
  /** Files changed locally, which can block an update. */
  localChanges: string[];
  checkedAt: string;
  /** A newer version whose installer for this computer is not published yet (still being built). */
  building?: string;
}

/** Progress of an update being applied. */
export interface UpdateProgress {
  running: boolean;
  step?: string;
  log: string[];
  error?: string;
  /** Finished, and the app must be restarted to use the new version. */
  restartRequired?: boolean;
  /** This copy runs from source (`pnpm dev`): the server restarts itself, the page only needs a reload. */
  fromSource?: boolean;
  finishedAt?: string;
  /** The installer ended but the app did not restart: `error` says so and the screen offers Retry. */
  installFailed?: boolean;
}

/**
 * Checks GitHub for new versions and updates a git checkout in place:
 * `git pull`, `pnpm install`, then the build. When KesherAI runs from source
 * with `pnpm dev`, the server and the UI reload by themselves afterwards.
 * Packaged installers will update through their own updater instead.
 */
/** What a started installer tells: when its process ended (the exit code, or null when unknown), and the child process (so the watchdog can kill it). */
export interface InstallerHandle {
  exited: Promise<number | null>;
  child?: import("node:child_process").ChildProcess;
}

/** How long after starting an installer a second one is refused (it runs a minute or two before it closes the app). */
export const INSTALL_LOCK_MS = 10 * 60_000;
/** If the app did not restart this long after the installer ended, the install is counted as failed and the lock is lifted. */
export const INSTALL_GRACE_MS = 2 * 60_000;
/** What the updates screen says when the installer ended and the app did not restart. */
export const INSTALL_FAILED_TEXT = "ההתקנה לא הסתיימה — נסה שוב";

/**
 * Whether "An update is being installed" still blocks a new try: from the installer's start for 10 minutes, but not
 * once the installer has ended and the app is still the old one after the grace period (the install failed silently).
 *
 * @param s - When the installer started (0: none) and, if known, when it ended (ms).
 * @param now - Now (ms).
 * @param grace - The grace after the installer's end (ms).
 */
export function installLocked(s: { startedAt: number; endedAt?: number | undefined }, now: number, grace = INSTALL_GRACE_MS): boolean {
  if (!s.startedAt || now - s.startedAt >= INSTALL_LOCK_MS) return false;
  return !(s.endedAt !== undefined && now - s.endedAt >= grace);
}

/** How an installed (not git) copy updates itself: from the project's GitHub releases. */
export interface PackagedUpdates {
  /** The installed app's version (e.g. Electron's app.getVersion()). */
  version: string;
  /** `owner/repo` on GitHub. */
  repo: string;
  /**
   * Runs a downloaded installer (and usually quits the app so it can replace it). It may return the installer's exit
   * (the exit code, or null when it could not be told), so a silent failure can be noticed (see {@link installLocked}).
   */
  install(file: string): Promise<void | InstallerHandle>;
  /** The GitHub API base (tests pass a fake server). */
  api?: string;
  /** Where a checked installer is kept, to pass on to the user's other computers (updates without GitHub). */
  feedDir?: string;
  /**
   * The installer's process mutex in the data folder (install-lock.ts): while it is held, no other KesherAI process
   * (a restarted server, the window's own updater) starts a second installer.
   */
  lockFile?: string;
}

/** Another of the user's computers that may have a newer installer. */
export interface UpdatePeer {
  name: string;
  url: string;
  token: string;
}

/** One try to run an installer, as the updates status lists it (newest first, at most {@link MAX_ATTEMPTS}). */
export interface UpdateAttempt {
  /** When the installer ended or was stopped (ISO time). */
  at: string;
  /** The version that was running. */
  from: string;
  /** The version the installer was meant to bring ("" when unknown). */
  to: string;
  /** The installer's exit code; null when it was killed or unknown. */
  exitCode: number | null;
  /** True when the installer ended well; flipped to false if the app is still the old version after the grace. */
  ok: boolean;
  /** A short reason when it failed. */
  reason: string;
}
/** How many attempts the updates status keeps. */
export const MAX_ATTEMPTS = 5;

/** How long an installer is allowed to run before it is considered hung and killed. */
export const INSTALL_TIMEOUT_MS = 15 * 60_000;

/**
 * Picks this system's installer from a release's files.
 *
 * @param names - The release's file names.
 * @param platform - `win32`, `darwin` or `linux`.
 * @param arch - `x64` or `arm64`.
 * @returns The file name, if there is one.
 */
export function installerFor(names: string[], platform = process.platform, arch = process.arch, appImage = !!process.env.APPIMAGE): string | undefined {
  if (platform === "win32") return names.find((n) => /setup.*\.exe$/i.test(n)) ?? names.find((n) => /\.exe$/i.test(n));
  if (platform === "darwin") {
    // electron-builder names the Intel disk image without an arch suffix and the Apple-silicon one "-arm64": on an
    // Intel Mac the fallback must not pick the arm64 image just because it is listed first.
    const dmgs = names.filter((n) => /\.dmg$/i.test(n));
    return dmgs.find((n) => new RegExp(`${arch}.*\\.dmg$`, "i").test(n)) ?? (arch === "arm64" ? dmgs[0] : (dmgs.find((n) => !/arm64/i.test(n)) ?? dmgs[0]));
  }
  // Linux: the same kind as the copy that runs (an AppImage replaces itself; a .deb install updates through the
  // system's package tool).
  const image = names.find((n) => /\.AppImage$/i.test(n));
  const deb = names.find((n) => /\.deb$/i.test(n));
  return appImage ? (image ?? deb) : (deb ?? image);
}

/** The janitor run before an update's space check: items KesherAI left in the temp folder, quiet for 10 minutes, go. */
const tempCleanup = () => runTempJanitor(() => undefined, { maxAgeMs: 10 * 60_000 });

/**
 * Whether an update error is the download server's own trouble (an HTTP 5xx answer), not a number that happens to
 * start with 5 (a version such as 0.6.589, or a size).
 *
 * @param msg - The error text.
 */
export function isServerTrouble(msg: string): boolean {
  return /\banswered 5\d\d\b/.test(msg);
}

// The version order, the space numbers and the feed checksum are the shared ones (kept under their old names here).
export { compareVersions, expectedSha512, MIN_INSTALL_FREE, MIN_INSTALL_FREE_AFTER_CLEANUP };

/**
 * The message when a drive an update needs is too full, or undefined when there is room: the shared check
 * (packages/shared/src/update-helpers.ts, also the Companion's) as one line, English then Hebrew.
 *
 * @param freeBytes - The free space on the fullest of the drives the update uses.
 * @param min - The least free space allowed (default {@link MIN_INSTALL_FREE}).
 */
export function installSpaceError(freeBytes: number, min = MIN_INSTALL_FREE): string | undefined {
  const say = sharedSpaceError(freeBytes, min);
  return say && `${say.en} / ${say.he}`;
}

/**
 * Throws {@link installSpaceError}'s message when one of the drives holding these folders is too full.
 *
 * @param folders - The folders the update writes to (the temp folder, the app's folder).
 * @param free - Reads a folder's free space (tests give their own); a drive that cannot be read is not counted.
 */
export async function assertInstallSpace(folders: string[], free: (path: string) => Promise<number> = async (p) => {
  const s = await statfs(p);
  return s.bavail * s.bsize;
}, janitor?: () => Promise<unknown>): Promise<void> {
  const measure = async () => Math.min(...(await Promise.all(folders.map((f) => free(f).catch(() => Infinity)))));
  let left = await measure();
  if (!installSpaceError(left)) return;
  // Short of room: the temp janitor frees what KesherAI itself left there first, and after it 3 GB are enough (the
  // installer is about 130 MB; the 5 GB were a margin that a drive with 166 GB of leftovers never reached).
  if (janitor) {
    await janitor().catch(() => undefined);
    left = await measure();
    const msg = installSpaceError(left, MIN_INSTALL_FREE_AFTER_CLEANUP);
    if (msg) throw new Error(msg);
    return;
  }
  throw new Error(installSpaceError(left)!);
}

/**
 * Where an update's installer is downloaded: one KesherAI folder inside the temp folder (or the data drive's installer
 * folder), emptied of older installers first. Each update used to leave its installer (~130 MB) loose in the temp
 * folder, one per release, never deleted (drive C filled up, 2026-12). The one being run cannot be deleted while it
 * runs; the next update deletes it. The `kesher-installer` folders of the other places an installer may have been
 * downloaded to before (the system temp folder before the data folder moved to another drive, or the data drive's own
 * temp, 0.6.588 and older) are emptied too, so moving the data folder never leaves an installer behind. A
 * `kesher-installer` that is a link or junction is never emptied (it leads to files KesherAI did not make): as the
 * download folder it is refused, as another folder it is skipped.
 *
 * @param name - The installer's file name from the release (only its last part is used).
 * @param root - The temp folder (tests give their own).
 * @param others - Other folders whose `kesher-installer` folder is emptied (never `root` itself).
 * @returns The path to download to.
 */
export async function installerPath(name: string, root = tmpdir(), others: string[] = []): Promise<string> {
  const dir = join(root, "kesher-installer");
  const keep = basename(name);
  const linked = (d: string) => lstat(d).then((s) => s.isSymbolicLink(), () => false);
  await mkdir(dir, { recursive: true });
  if (await linked(dir)) throw new Error("The installer folder is a link to another place, so it is not used.");
  for (const f of await readdir(dir).catch(() => [] as string[])) {
    if (f !== keep) await rm(join(dir, f), { recursive: true, force: true }).catch(() => undefined);
  }
  for (const other of new Set(others.map((o) => resolve(o, "kesher-installer")))) {
    if (other === resolve(dir) || (await linked(other))) continue;
    for (const f of await readdir(other).catch(() => [] as string[])) await rm(join(other, f), { recursive: true, force: true }).catch(() => undefined);
  }
  return join(dir, keep);
}
/**
 * {@link installerPath} with fallbacks: the first folder that can be made wins, so one folder that cannot be made (a
 * data-drive path that is gone, a temp variable that points nowhere: the 0.6.626 update failed once at 0.0 s with
 * "mkdir '\\?'") never stops an update. The last error is thrown only when no folder works.
 *
 * @param name - The installer's file name.
 * @param places - Folders to try in order, each with the others whose old installers are emptied.
 * @returns The path to download to.
 */
export async function installerPathAny(name: string, places: Array<{ root?: string; others?: string[] }>): Promise<string> {
  let last: unknown;
  for (const pl of places) {
    try {
      return await installerPath(name, pl.root, pl.others ?? []);
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error("No folder for the installer could be made.");
}

/** Updates KesherAI: a git checkout in place, or an installed copy from GitHub releases. */
export class Updater {
  private packagedProgress: UpdateProgress = { running: false, log: [] };
  private pending?: { url: string; name: string; size: number; feedUrl?: string; headers?: Record<string, string>; from?: string };
  /** The user's other computers that are online now (set once "My devices" is ready). */
  private peers: () => UpdatePeer[] = () => [];

  /**
   * Lets updates come from the user's other computers too, when one has a newer installer than GitHub.
   * @param peers - The other computers online now, with their address and token.
   */
  setPeers(peers: () => UpdatePeer[]): void {
    this.peers = peers;
  }
  /** When an installer was started (ms): until the app restarts, a second one must not start beside it. */
  private installerStartedAt = 0;
  /** When that installer's process ended (ms), if it was told. */
  private installerEndedAt: number | undefined;
  /** A checked installer that was downloaded and not started: the app keeps it for its next close. */
  private kept?: { name: string; file: string; sha512: string } | undefined;

  /** @returns The version of the downloaded installer that waits for the app to close. */
  keptVersion(): string | undefined {
    return this.kept && /(\d+\.\d+\.\d+)/.exec(this.kept.name)?.[1];
  }

  /** The kept installer for `name`, when its file is still the one that was checked. */
  private async keptFile(name: string): Promise<{ name: string; file: string; sha512: string } | undefined> {
    const kept = this.kept;
    if (kept?.name !== name) return undefined;
    const have = await readFile(kept.file).then((b) => createHash("sha512").update(b).digest("base64"), () => "");
    if (have === kept.sha512) return kept;
    this.kept = undefined;
    return undefined;
  }

  /** The last installer tries, newest first. */
  private attempts: UpdateAttempt[] = [];

  /** @returns The last installer tries (newest first, at most 5), for `GET /api/updates`. */
  lastAttempts(): UpdateAttempt[] {
    return this.attempts.map((a) => ({ ...a }));
  }

  /** Records one try and returns it (the list keeps the newest {@link MAX_ATTEMPTS}). */
  private noteAttempt(to: string, exitCode: number | null, ok: boolean, reason: string): UpdateAttempt {
    const a: UpdateAttempt = { at: new Date().toISOString(), from: this.packaged?.version ?? "", to, exitCode, ok, reason };
    this.attempts = [a, ...this.attempts].slice(0, MAX_ATTEMPTS);
    return a;
  }

  /** The grace after the installer's end (tests make it short). */
  private installGraceMs = INSTALL_GRACE_MS;

  /**
   * Sets the grace after the installer ended, before the install counts as failed (the default is 2 minutes).
   *
   * @param ms - Milliseconds.
   */
  setInstallGrace(ms: number): void {
    this.installGraceMs = ms;
  }

  /**
   * Told when an install failed (stuck, an error code, or the app still the old one after the grace), with the error
   * text; the server sends it to the phone.
   */
  onInstallFailed?: (error: string) => void;
  /**
   * Told when an update could not even start its installer (download, fingerprint, space, or the window refusing the
   * file), with the error text; "install when free" waits again instead of keeping new work stopped (library.ts).
   */
  onApplyFailed?: (error: string) => void;

  /** Marks the install as failed in the progress (with Retry) and tells {@link onInstallFailed}. */
  private installFailed(error: string): void {
    this.packagedProgress = { ...this.packagedProgress, running: false, step: "Failed", error, installFailed: true };
    try {
      this.onInstallFailed?.(error);
    } catch {
      // A notification must never break the updater.
    }
  }

  /**
   * An update that was asked for could not start and no caller is left to tell (the fallback from the update in
   * parts): written to the update log, shown in the progress with Retry, and told on.
   *
   * @param reason - Why (English).
   */
  async reportStartFailed(reason: string): Promise<void> {
    const msg = redact(reason);
    console.error(`[update] the installer did not start: ${msg}`);
    this.noteAttempt("", null, false, msg);
    this.packagedProgress = { ...this.packagedProgress, log: [...this.packagedProgress.log, `Failed: ${msg}`].slice(-200) };
    this.installFailed(msg);
    this.onApplyFailed?.(msg);
    await this.note(`Failed: ${msg}`);
  }

  /**
   * Writes a one-line update log, for what happens outside an installer's download (the update in parts).
   *
   * @param text - The line (English).
   */
  async note(text: string): Promise<void> {
    if (!this.logDir) return;
    try {
      await mkdir(this.logDir, { recursive: true });
      await writeFile(join(this.logDir, `update-${new Date().toISOString().replace(/[:.]/g, "-")}.log`), `${new Date().toISOString()} ${redact(text)}\n`);
    } catch {
      // A log that cannot be written never stops the update.
    }
  }

  /** @returns Whether an installer started recently and still blocks a new try. */
  private get installBusy(): boolean {
    return installLocked({ startedAt: this.installerStartedAt, endedAt: this.installerEndedAt }, Date.now(), this.installGraceMs);
  }

  /** Liveness check of the process that holds the lock file (tests pass their own). */
  pidAlive: (pid: number) => boolean = pidAlive;

  /** What the lock file is judged against now. */
  private lockNow() {
    return { now: Date.now(), running: this.packaged?.version ?? "", alive: this.pidAlive, lockMs: INSTALL_LOCK_MS, graceMs: this.installGraceMs };
  }

  /**
   * Throws when an installer runs, in this process or (by the lock file) in another KesherAI process.
   *
   * @param text - The error text.
   */
  private async assertNotInstalling(text: string): Promise<void> {
    if (this.installBusy) throw new Error(text);
    await this.lockRelease;
    const file = this.packaged?.lockFile;
    const held = file ? await installLockHeld(file, this.lockNow()).catch(() => undefined) : undefined;
    if (held) throw new Error(`${text} (another KesherAI process started the installer${held.to ? ` for ${held.to}` : ""})`);
  }

  /**
   * Takes the lock file before an installer starts.
   *
   * @param startedAt - The start time written to the file.
   * @param to - The version the installer brings.
   * @throws Error when another process holds it.
   */
  private async takeLock(startedAt: number, to: string): Promise<void> {
    const file = this.packaged?.lockFile;
    if (!file) return;
    await this.lockRelease;
    const rec: InstallLockRecord = { pid: process.pid, startedAt, from: this.packaged?.version ?? "", to };
    const held = await acquireInstallLock(file, rec, this.lockNow());
    if (held) throw new Error(`An update is being installed by another KesherAI process${held.to ? ` (${held.to})` : ""}; try again when it ends.`);
  }

  /** Frees the lock file this process took (after a failed or stuck install). */
  private freeLock(startedAt: number): void {
    const file = this.packaged?.lockFile;
    if (file) this.lockRelease = releaseInstallLock(file, startedAt).catch(() => undefined);
  }

  /** The last lock release under way (a retry waits for it). */
  private lockRelease: Promise<void> | undefined;

  /**
   * Notes that the update in parts failed and the full installer is used instead (parts-update.ts `onFallback`), so a
   * failure such as "The ZIP file is damaged" shows in the last tries and the update log instead of passing silently.
   *
   * @param reason - Why the parts could not be used (English).
   * @param to - The version the parts were meant to bring ("" when unknown).
   */
  notePartsFallback(reason: string, to = ""): void {
    this.noteAttempt(to, null, false, `the update in parts failed (${reason}); the full installer is used instead`);
    this.packagedProgress = { ...this.packagedProgress, log: [...this.packagedProgress.log, `Update in parts failed: ${redact(reason)}; using the full installer`].slice(-200) };
  }

  /**
   * Watches a started installer: when it ends and the app (this process) is still running after the grace period,
   * the install failed silently. The lock is lifted and the progress shows the error with Retry.
   *
   * @param exited - The installer's exit.
   * @param line - Writes a line to the update log.
   * @param saveLog - Saves the log.
   */
  private watchInstaller(handle: InstallerHandle, to: string, line: (t: string) => void, saveLog: () => Promise<void>): void {
    const started = this.installerStartedAt;
    // Kill the installer if it runs longer than the timeout (stuck installer).
    const timeoutTimer = setTimeout(() => {
      if (this.installerStartedAt !== started) return;
      line(`Installer has been running for ${(INSTALL_TIMEOUT_MS / 1000 / 60).toFixed(0)} minutes without finishing; killing it`);
      handle.child?.kill("SIGKILL");
      this.freeLock(started);
      this.installerStartedAt = 0;
      this.installerEndedAt = undefined;
      this.noteAttempt(to, null, false, `stuck for ${INSTALL_TIMEOUT_MS / 60_000} minutes; stopped`);
      this.installFailed("ההתקנה נתקעה והופסקה — נסה שוב");
      void saveLog();
    }, INSTALL_TIMEOUT_MS);
    timeoutTimer.unref?.();
    void handle.exited.catch(() => null).then((code) => {
      if (this.installerStartedAt !== started) return;
      clearTimeout(timeoutTimer);
      this.installerEndedAt = Date.now();
      // Non-zero exit code: the installer failed, report immediately.
      if (code !== null && code !== 0) {
        line(`Installer ended with error (exit code ${code})`);
        this.freeLock(started);
        this.installerStartedAt = 0;
        this.installerEndedAt = undefined;
        this.noteAttempt(to, code, false, `the installer ended with exit code ${code}`);
        this.installFailed(`ההתקנה הסתיימה עם קוד שגיאה ${code} — נסה שוב`);
        void saveLog();
        return;
      }
      // Exit 0 counts as ok for now; if this process is still the old version after the grace, it is flipped to failed.
      const attempt = this.noteAttempt(to, code, true, "");
      line(`The installer ended (exit code ${code ?? "unknown"}); waiting for the app to restart`);
      const timer = setTimeout(() => {
        if (this.installerStartedAt !== started) return;
        this.freeLock(started);
        this.installerStartedAt = 0;
        this.installerEndedAt = undefined;
        attempt.ok = false;
        attempt.reason = "the installer ended but the app is still the old version";
        line(`The app did not restart after the installer ended (exit code ${code ?? "unknown"}): the install did not finish`);
        this.installFailed(INSTALL_FAILED_TEXT);
        void saveLog();
      }, this.installGraceMs);
      timer.unref?.();
    });
  }

  /** kesherd's reader of GitHub's lists (kesherd-web.ts), set by the server; unset: the app fetches itself. */
  web?: import("./kesherd-web.js").KesherdWeb;

  /**
   * @param root - The repository folder (defaults to three levels above this file).
   * @param packaged - For installed copies: where releases come from and how to run an installer.
   */
  constructor(
    private readonly root = resolve(import.meta.dirname, "../../.."),
    private readonly packaged?: PackagedUpdates,
    /** Where update logs are kept (the last ten), with timings and no secrets. */
    private readonly logDir?: string,
  ) {}

  private git(...args: string[]): Promise<string> {
    return exec("git", ["-C", this.root, ...args], { windowsHide: true, timeout: 60_000 }).then((r) => r.stdout.trim());
  }

  /** @returns Version, commit, and how this copy was installed. */
  async version(): Promise<VersionInfo> {
    let version = this.packaged?.version ?? "0.0.0";
    try {
      version = (JSON.parse(readFileSync(join(this.root, "package.json"), "utf8")) as { version: string }).version;
    } catch {
      // not inside the repo (packaged build): the app told us its version
    }
    if (!existsSync(join(this.root, ".git"))) return { version, install: "package" };
    const commit = await this.git("rev-parse", "--short", "HEAD").catch(() => undefined);
    return { version, ...(commit ? { commit } : {}), install: "git" };
  }

  /**
   * Fetches from GitHub and lists what is new.
   *
   * @returns What would change.
   * @throws Error if this is not a git checkout or GitHub cannot be reached.
   */
  async check(): Promise<UpdateCheck> {
    const info = await this.version();
    if (info.install !== "git") return this.checkRelease(info);
    const branch = (await this.git("rev-parse", "--abbrev-ref", "HEAD")) || "main";
    await this.git("fetch", "--quiet", "origin", branch);
    const log = await this.git("log", "--format=%h%x09%s", `HEAD..origin/${branch}`, "-n", "50");
    const newCommits = log ? log.split("\n").map((l) => ({ hash: l.split("\t")[0]!, subject: l.split("\t").slice(1).join("\t") })) : [];
    let latestVersion: string | undefined;
    try {
      latestVersion = (JSON.parse(await this.git("show", `origin/${branch}:package.json`)) as { version: string }).version;
    } catch {
      latestVersion = undefined;
    }
    // Untracked files (like a stray download) never block `git pull --ff-only`.
    const status = await this.git("status", "--porcelain", "--untracked-files=no");
    const localChanges = status ? status.split("\n").map((l) => l.slice(3)) : [];
    return { ...info, newCommits, ...(latestVersion ? { latestVersion } : {}), localChanges, checkedAt: new Date().toISOString() };
  }

  /**
   * Installed copies: the newest installer for this system, from GitHub or from one of the user's
   * other computers (one that built it, or already downloaded it), whichever is newer.
   */
  private async checkRelease(info: VersionInfo, force = false): Promise<UpdateCheck> {
    let gh: UpdateCheck | undefined;
    let ghError: Error | undefined;
    try {
      gh = await this.checkGitHub(info, force);
    } catch (err) {
      ghError = err as Error;
    }
    const peer = await this.checkPeers().catch(() => undefined);
    const have = gh?.latestVersion && gh.newCommits.length ? gh.latestVersion : info.version;
    if (peer && (compareVersions(peer.version, have) > 0 || (force && !gh?.newCommits.length && compareVersions(peer.version, info.version) >= 0))) {
      this.pending = peer.pending;
      const { building, ...rest } = gh ?? { ...info, newCommits: [], localChanges: [], checkedAt: new Date().toISOString() };
      void building;
      return { ...rest, newCommits: [{ hash: `v${peer.version}`, subject: `KesherAI ${peer.version} (from ${peer.pending.from})` }], latestVersion: peer.version, checkedAt: new Date().toISOString() };
    }
    if (gh) return gh;
    throw ghError ?? new Error("No update source answered.");
  }

  /** The newest installer for this system on the user's other computers that are online. */
  private async checkPeers(): Promise<{ version: string; pending: NonNullable<Updater["pending"]> } | undefined> {
    let best: { version: string; pending: NonNullable<Updater["pending"]> } | undefined;
    await Promise.all(
      this.peers().map(async (p) => {
        const base = `${p.url.replace(/\/$/, "")}/api/updates/feed`;
        const headers = { authorization: `Bearer ${p.token}`, "user-agent": "KesherAI" };
        const res = await fetch(`${base}/${feedName()}`, { headers, signal: AbortSignal.timeout(5000) }).catch(() => undefined);
        if (!res?.ok) return;
        const feed = parseFeed(await res.text().catch(() => ""));
        const name = feed && installerFor(feed.files.map((f) => f.name));
        const file = feed?.files.find((f) => f.name === name);
        if (!feed || !file?.sha512) return;
        if (best && compareVersions(feed.version, best.version) <= 0) return;
        best = { version: feed.version, pending: { url: `${base}/${encodeURIComponent(file.name)}`, name: file.name, size: file.size, feedUrl: `${base}/${feedName()}`, headers, from: p.name } };
      }),
    );
    return best;
  }

  private historyCache?: { at: number; list: Array<{ version: string; date?: string; notes: string[] }> };

  /**
   * What's new: the last releases with their notes (the release's bullet points), newest first. From GitHub,
   * remembered for ten minutes; an empty list when GitHub cannot be reached.
   *
   * @param count - How many releases (default 8).
   */
  async history(count = 8): Promise<Array<{ version: string; date?: string; notes: string[] }>> {
    if (!this.packaged) return [];
    if (this.historyCache && Date.now() - this.historyCache.at < 600_000) return this.historyCache.list.slice(0, count);
    type Release = { tag_name: string; body?: string | null; draft?: boolean; prerelease?: boolean; published_at?: string | null };
    const res = (await this.web?.(`${this.packaged.api ?? "https://api.github.com"}/repos/${this.packaged.repo}/releases?per_page=30`, { headers: { accept: "application/vnd.github+json", "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) })) ?? await fetchRetrying(`${this.packaged.api ?? "https://api.github.com"}/repos/${this.packaged.repo}/releases?per_page=30`, { headers: { accept: "application/vnd.github+json", "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
    if (!res?.ok) return this.historyCache?.list.slice(0, count) ?? [];
    const list = ((await res.json()) as Release[])
      .filter((r) => !r.draft && !r.prerelease && /^v?\d+\.\d+\.\d+$/.test(r.tag_name))
      .sort((a, b) => compareVersions(b.tag_name, a.tag_name))
      .slice(0, 20)
      .map((r) => ({
        version: r.tag_name.replace(/^v/, ""),
        ...(r.published_at ? { date: r.published_at } : {}),
        notes: (r.body ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[-*] /.test(l)).map((l) => l.replace(/^[-*] /, "").replace(/\*\*/g, "")).slice(0, 8),
      }));
    this.historyCache = { at: Date.now(), list };
    return list.slice(0, count);
  }

  /** Installed copies: is there a newer release on GitHub, with an installer for this system? */
  private async checkGitHub(info: VersionInfo, force = false): Promise<UpdateCheck> {
    if (!this.packaged) throw new Error("This copy was not installed with git, so it cannot update itself here.");
    type Release = { tag_name: string; name?: string; body?: string; draft?: boolean; prerelease?: boolean; assets: Array<{ name: string; browser_download_url: string; size: number }> };
    const res = (await this.web?.(`${this.packaged.api ?? "https://api.github.com"}/repos/${this.packaged.repo}/releases?per_page=10`, { headers: { accept: "application/vnd.github+json", "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) })) ?? await fetchRetrying(`${this.packaged.api ?? "https://api.github.com"}/repos/${this.packaged.repo}/releases?per_page=10`, { headers: { accept: "application/vnd.github+json", "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return { ...info, newCommits: [], localChanges: [], checkedAt: new Date().toISOString() };
    let releases: Release[];
    if (res.ok) releases = ((await res.json()) as Release[]).filter((r) => !r.draft && !r.prerelease && /^v?\d+\.\d+\.\d+$/.test(r.tag_name));
    else if (res.status === 403 || res.status === 429) releases = [await this.releaseFromFeed()];
    else throw new Error(`GitHub answered ${res.status} while looking for a new version.`);
    releases.sort((a, b) => compareVersions(b.tag_name.replace(/^v/, ""), a.tag_name.replace(/^v/, "")));
    // The newest release that has an installer for this computer (a newer one may still be building).
    const usable = releases.find((r) => installerFor(r.assets.map((a) => a.name)));
    const newest = releases[0];
    const building = newest && newest !== usable && compareVersions(newest.tag_name.replace(/^v/, ""), info.version) > 0 ? newest.tag_name.replace(/^v/, "") : undefined;
    if (!usable) return { ...info, newCommits: [], localChanges: [], checkedAt: new Date().toISOString(), ...(building ? { building } : {}) };
    const rel = usable;
    const latestVersion = rel.tag_name.replace(/^v/, "");
    const newer = compareVersions(latestVersion, info.version) > 0;
    const file = installerFor(rel.assets.map((a) => a.name));
    const asset = rel.assets.find((a) => a.name === file);
    // The installer's sha512 is in the release's update feed (latest.yml): checked before it runs.
    const feedName = process.platform === "darwin" ? "latest-mac.yml" : process.platform === "linux" ? "latest-linux.yml" : "latest.yml";
    const feed = rel.assets.find((a) => a.name === feedName);
    this.pending = (newer || force) && asset ? { url: asset.browser_download_url, name: asset.name, size: asset.size, ...(feed ? { feedUrl: feed.browser_download_url } : {}) } : undefined;
    // What's new: the release notes' bullet points, shown like the git copy's list of changes.
    const notes = (rel.body ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[-*] /.test(l)).map((l) => l.replace(/^[-*] /, "").replace(/\*\*/g, "")).slice(0, 12);
    const newCommits = newer ? (notes.length ? notes : [rel.name ?? `v${latestVersion}`]).map((subject, i) => ({ hash: i === 0 ? `v${latestVersion}` : "", subject })) : [];
    return { ...info, newCommits, latestVersion, localChanges: [], checkedAt: new Date().toISOString(), ...(building ? { building } : {}) };
  }

  /**
   * When GitHub's API limit is reached (403), reads the update feed the
   * installer build publishes next to the files (latest.yml), which is not limited.
   */
  private async releaseFromFeed(): Promise<{ tag_name: string; name?: string; body?: string; assets: Array<{ name: string; browser_download_url: string; size: number }> }> {
    const feed = process.platform === "darwin" ? "latest-mac.yml" : process.platform === "linux" ? "latest-linux.yml" : "latest.yml";
    const base = `https://github.com/${this.packaged!.repo}/releases/latest/download`;
    const res = await fetchRetrying(`${base}/${feed}`, { headers: { "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GitHub is busy right now (${res.status}). Try again in a few minutes.`);
    const yml = await res.text();
    const version = /^version:\s*['"]?([^'"\s]+)/m.exec(yml)?.[1];
    if (!version) throw new Error("The update feed could not be read.");
    const files = [...yml.matchAll(/^\s*-?\s*url:\s*['"]?([^'"\s]+)/gm)].map((m) => m[1]!);
    const sizes = [...yml.matchAll(/^\s*size:\s*(\d+)/gm)].map((m) => Number(m[1]));
    return { tag_name: `v${version}`, name: `KesherAI ${version}`, assets: [...new Set(files)].map((name, i) => ({ name, size: sizes[i] ?? 0, browser_download_url: `${base}/${name}` })) };
  }

  /** Installed copies: downloads the installer with progress, then runs it. */
  private async applyRelease(): Promise<UpdateProgress> {
    if (!this.packaged) throw new Error("This copy cannot update itself.");
    await assertInstallSpace([tmpdir(), this.root], undefined, tempCleanup);
    if (!this.pending) await this.checkRelease(await this.version());
    const p = this.pending;
    if (!p) throw new Error("There is no newer version with an installer for this computer.");
    const installer = this.packaged;
    const prog = (step: string, line?: string) => {
      this.packagedProgress = { ...this.packagedProgress, step, log: line ? [...this.packagedProgress.log, line].slice(-200) : this.packagedProgress.log };
    };
    const t0 = Date.now();
    const stamp = () => `[${((Date.now() - t0) / 1000).toFixed(1)} s]`;
    const logLines: string[] = [];
    const line = (text: string) => {
      const l = redact(`${stamp()} ${text}`);
      logLines.push(`${new Date().toISOString()} ${l}`);
      prog(this.packagedProgress.step ?? "", l);
    };
    const saveLog = async () => {
      if (!this.logDir) return;
      try {
        await mkdir(this.logDir, { recursive: true });
        await writeFile(join(this.logDir, `update-${new Date(t0).toISOString().replace(/[:.]/g, "-")}.log`), `${logLines.join("\n")}\n`);
        const old = (await readdir(this.logDir)).filter((f) => /^update-.*\.log$/.test(f)).sort().slice(0, -10);
        for (const f of old) await rm(join(this.logDir, f), { force: true });
      } catch {
        // a log that cannot be written never stops the update
      }
    };
    // Already downloaded and checked (the automatic update keeps it for the next close): started now, not fetched again.
    const ready = await this.keptFile(p.name);
    this.packagedProgress = { running: true, step: ready ? "Installing" : "Downloading", log: [] };
    line(`Updating to ${p.name} (${(p.size / 1048576).toFixed(0)} MB) from ${p.from ?? "GitHub"}`);
    void (async () => {
      try {
        let file = ready?.file ?? "";
        let sha512 = ready?.sha512 ?? "";
        if (!ready) {
          // Data folder on another drive: the installer goes to its installers folder (the window's guard allows that
          // folder, host-guards.ts); older downloads in the system temp and in the data drive's temp are removed.
          const lay = dataLayout();
          file = await installerPathAny(p.name, [
            ...(lay && !lay.onSystemDrive ? [{ root: lay.installers, others: [systemTempDir(), lay.tmp] }] : [{}]),
            { root: join(this.root, "tmp") },
          ]);
          let lastLogged = 0;
          await fastDownload(p.url, file, {
            size: p.size,
            headers: p.headers ?? { "user-agent": "KesherAI" },
            log: line,
            onProgress: (got, total, bps) => {
              const pct = Math.floor((got / total) * 100);
              const eta = bps > 0 ? Math.round((total - got) / bps) : 0;
              prog(`Downloading ${pct}% · ${(bps / 1048576).toFixed(1)} MB/s · ${eta} s left`);
              if (pct - lastLogged >= 25) {
                lastLogged = pct;
                line(`${pct}% at ${(bps / 1048576).toFixed(1)} MB/s`);
              }
            },
          });
          // Integrity: the file must match the sha512 the release published for it.
          const feedUrl = p.feedUrl ?? `https://github.com/${installer.repo}/releases/latest/download/${process.platform === "darwin" ? "latest-mac.yml" : process.platform === "linux" ? "latest-linux.yml" : "latest.yml"}`;
          const yml = await fetchRetrying(feedUrl, { headers: p.headers ?? { "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.text() : ""), () => "");
          const want = expectedSha512(yml, p.name);
          if (want) {
            sha512 = want;
            const have = createHash("sha512").update(await readFile(file)).digest("base64");
            if (have !== want) {
              await rm(file, { force: true });
              throw new Error("The downloaded installer does not match the release's fingerprint (sha512), so it was deleted and not run. Try again.");
            }
            line("Checked the installer's sha512 against the release: it matches");
            // Keep a copy to pass on to the user's other computers (updates without GitHub).
            if (installer.feedDir) {
              // The running version's installer first moves aside, so a failed update can go back to it (update-guard.ts).
              await keepPrevious(installer.feedDir, join(dirname(installer.feedDir), "update-previous"), installer.version).catch(() => false);
              await keepForFeed(installer.feedDir, file, yml).catch(() => undefined);
            }
          } else {
            // No fingerprint to check against (the feed did not load, or it is for another file): never run an
            // installer unchecked (audit 2026-11, S1).
            await rm(file, { force: true });
            throw new Error("Could not check the installer against the release's fingerprint (sha512), so it was deleted and not run. Check the internet connection and try again.");
          }
          line(`Downloaded in ${((Date.now() - t0) / 1000).toFixed(0)} s; starting the installer`);
        } else line("Already downloaded; starting the installer");
        prog("Installing");
        const to = /(\d+\.\d+\.\d+)/.exec(p.name)?.[1] ?? "";
        const startedAt = Date.now();
        // The process mutex: a second KesherAI process must not start an installer beside this one.
        await this.takeLock(startedAt, to);
        let handle: void | InstallerHandle;
        try {
          handle = await installer.install(file);
        } catch (err) {
          this.freeLock(startedAt);
          // The installer itself did not start: this also goes to the phone.
          this.installFailed((err as Error).message);
          throw err;
        }
        this.kept = handle ? undefined : { name: p.name, file, sha512 };
        if (handle && typeof handle === "object" && "exited" in handle) {
          this.installerStartedAt = startedAt;
          this.installerEndedAt = undefined;
          this.watchInstaller(handle, to, line, saveLog);
          line("The installer started; the app restarts when it finishes");
        } else {
          // No installer to watch: the window keeps it for the next time KesherAI closes (automatic updates), or the
          // system opened it (macOS disk image). Nothing runs now, so neither lock is held for it: the lock file, or
          // this process's own "an installer is running", which refused "update now" for the next 10 minutes.
          this.freeLock(startedAt);
          line("The new version is ready: it installs when KesherAI next closes or restarts (or now, if the installer opened)");
        }
        this.packagedProgress = { ...this.packagedProgress, running: false, step: "Done", finishedAt: new Date().toISOString() } as UpdateProgress;
      } catch (err) {
        const msg = (err as Error).message;
        line(`Failed: ${msg}`);
        // Only a server error of the download itself ("the server answered 503") is GitHub's trouble; a version or a
        // size in the text (0.6.5xx) is not.
        this.packagedProgress = { ...this.packagedProgress, running: false, error: isServerTrouble(msg) ? `${msg} GitHub's downloads are having trouble; try again in a few minutes.` : msg };
        this.onApplyFailed?.(msg);
      } finally {
        await saveLog();
      }
    })();
    return this.packagedProgress;
  }

  /** Where the detached update script writes its progress (survives server restarts). */
  private get statusFile(): string {
    // Inside the repo (git-ignored), so the file is easy to find when something goes wrong.
    return existsSync(join(this.root, ".git")) ? join(this.root, ".kesher-update.json") : join(tmpdir(), `kesher-update-${createHash("sha1").update(this.root).digest("hex").slice(0, 10)}.json`);
  }

  /**
   * What kesherd needs to read {@link status} from the script's file (port/library_updates.rs).
   *
   * @returns The headers; undefined for a packaged install (its progress is in memory).
   */
  statusAsk(): Record<string, string> | undefined {
    if (this.packaged && !existsSync(join(this.root, ".git"))) return undefined;
    return { "x-kesher-update-status": this.statusFile, "x-kesher-from-source": import.meta.url.endsWith(".ts") ? "1" : "0" };
  }

  /** @returns The progress of the current or last update. */
  status(): UpdateProgress {
    if (this.packaged && !existsSync(join(this.root, ".git"))) return this.packagedProgress;
    const fromSource = import.meta.url.endsWith(".ts");
    try {
      // The script may be writing the file at this very moment; read it again once if it is half-written.
      let raw = readFileSync(this.statusFile, "utf8");
      if (!raw.trim().endsWith("}")) raw = readFileSync(this.statusFile, "utf8");
      const p = JSON.parse(raw) as UpdateProgress;
      const done = !p.running && !p.error && p.step === "Done";
      return { ...p, log: p.log.slice(-200), fromSource, ...(done ? { restartRequired: !fromSource } : {}) };
    } catch {
      return { running: existsSync(this.statusFile), step: "Working", log: [], fromSource };
    }
  }

  /**
   * Installed copies: downloads the latest version's installer and runs it,
   * even when it is the version already installed (a repair).
   *
   * @returns The initial progress.
   */
  async reinstall(): Promise<UpdateProgress> {
    if (this.status().running) throw new Error("An update is already running.");
    // The installer runs for a minute or two before it closes the app: a second "Update" in that time started a
    // second installer beside it, and the app did not come back (found on the PC, 2026-11-15, 0.6.237).
    await this.assertNotInstalling("An update is being installed; KesherAI restarts when it finishes.");
    const info = await this.version();
    if (info.install === "git") throw new Error("This copy runs from the source code: use git to get a fresh copy.");
    await this.checkRelease(info, true);
    return this.applyRelease();
  }

  /**
   * Runs an installer that is already on this computer (the update guard's rollback to the previous version, kept by
   * update-feed.ts `keepPrevious`). Installed copies only; the installer restarts KesherAI.
   *
   * @param file - The kept installer.
   * @throws Error when this copy cannot run installers or one is already running.
   */
  async runKeptInstaller(file: string): Promise<void> {
    if (!this.packaged || existsSync(join(this.root, ".git"))) throw new Error("This copy cannot run installers.");
    await this.assertNotInstalling("An update is being installed.");
    await assertInstallSpace([this.root], undefined, tempCleanup);
    const startedAt = Date.now();
    await this.takeLock(startedAt, "");
    try {
      await this.packaged.install(file);
    } catch (err) {
      this.freeLock(startedAt);
      throw err;
    }
    this.installerStartedAt = startedAt;
    this.installerEndedAt = undefined;
  }

  /**
   * Starts updating in the background, in a separate process so it keeps
   * going if the server restarts. Poll {@link status} for progress.
   *
   * @returns The initial progress.
   * @throws Error if an update is already running or this is not a git checkout.
   */
  async apply(): Promise<UpdateProgress> {
    if (this.status().running) throw new Error("An update is already running.");
    // The installer runs for a minute or two before it closes the app: a second "Update" in that time started a
    // second installer beside it, and the app did not come back (found on the PC, 2026-11-15, 0.6.237).
    await this.assertNotInstalling("An update is being installed; KesherAI restarts when it finishes.");
    const info = await this.version();
    if (info.install !== "git") return this.applyRelease();
    await assertInstallSpace([this.root], undefined, tempCleanup);
    writeFileSafeSync(this.statusFile, JSON.stringify({ running: true, step: "Starting", log: [] }));
    const child = spawn(process.execPath, [join(this.root, "scripts", "update.mjs"), this.statusFile], {
      cwd: this.root,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      // Electron's own binary runs as plain Node with this set.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    child.unref();
    return this.status();
  }
}

/**
 * Notes the version that runs now in a small file and says whether KesherAI was updated since the last start, so the
 * phone hears "KesherAI updated to X" once. The first start (no file) and a downgrade say nothing.
 *
 * @param file - The file that keeps the last version (in KesherAI's data folder).
 * @param version - The version that runs now.
 * @returns The version it was updated from, or undefined.
 */
export async function noteRunVersion(file: string, version: string): Promise<string | undefined> {
  const before = (await readFile(file, "utf8").catch(() => "")).trim();
  if (before !== version) await writeFile(file, version, "utf8").catch(() => undefined);
  return before && /^\d+(\.\d+)*$/.test(before) && compareVersions(version, before) > 0 ? before : undefined;
}
