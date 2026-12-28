import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { compareVersions } from "./updates.js";
import { bi } from "./ui-lang.js";
import { writeFileSafe } from "./replace-file.js";

/**
 * The update guard (autonomy loop 4/5): after an update restarts KesherAI, a quick self-check runs (the server
 * answers, /api/health is ok, the web page loads, the model list answers, and the hub link is up again when it was up
 * before). When the check does not pass within {@link HEALTH_WINDOW_MS}, the previous version's installer (kept on
 * disk, update-feed.ts `keepPrevious`) is run again, the new version is marked "bad" (the automatic update skips it),
 * the phone hears "Update X rolled back: <reason>" once, and the self-release (autonomy.ts) pauses until a version
 * newer than the bad one runs.
 *
 * How others do it: Chrome and Edge keep the previous version beside the new one and switch back when the new one
 * crashes at start; ChromeOS and Android A/B updates boot the new slot and fall back to the old one when the boot is
 * not marked good within a time; Kubernetes rolls a deployment back when its readiness probe fails. KesherAI takes the
 * same shape at app level: a probe window after the restart, the old package kept, and the bad version remembered.
 *
 * The state is a small JSON file in KesherAI's data folder, so it survives the restarts it is about.
 */

/** How long after the restart the self-check may take before the update counts as failed. */
export const HEALTH_WINDOW_MS = 3 * 60_000;
/** How often the self-check is tried inside the window. */
export const HEALTH_EVERY_MS = 15_000;

/** One self-check's answers. `hub` is left out when the hub link was not up before the update. */
export interface HealthResults {
  /** The server answered at all. */
  server: boolean;
  /** GET /api/health answered ok. */
  health: boolean;
  /** The web page loaded (index.html). */
  web: boolean;
  /** The local model list answered. */
  models: boolean;
  /** The hub link is up. */
  hub?: boolean;
}

/** The last rollback, for the Updates card. */
export interface RollbackRecord {
  /** The version that failed. */
  from: string;
  /** The version it went back to. */
  to: string;
  at: number;
  /** Why (English, short). */
  reason: string;
  /** Whether the previous installer was found and started (false: only marked bad; the user reinstalls). */
  reinstalled: boolean;
}

/** What the guard keeps on disk. */
export interface GuardState {
  /** An install that was started and not yet checked. */
  pending?: { from: string; to: string; at: number; hubUp: boolean };
  /** A rollback started: the next start only clears it. */
  rollingBack?: { from: string; to: string };
  /** Versions that failed their self-check (the automatic update skips them). */
  bad: string[];
  lastRollback?: RollbackRecord;
  /** The last version that passed its check. */
  lastOk?: { version: string; at: number };
  /** The last install that never happened (the installer ended or quit silently; the old version started again). */
  lastNotInstalled?: NotInstalledRecord;
}

/** An install that failed silently, noticed at the next start (the old version still runs), for the Updates card. */
export interface NotInstalledRecord {
  /** The version that still runs. */
  from: string;
  /** The version the installer was meant to bring. */
  to: string;
  /** When the installer was started. */
  startedAt: number;
  /** When the next start noticed it. */
  at: number;
}

/**
 * Whether a pending install that did not happen is a silent failure worth telling: the running version is older than
 * the one being installed (a newer one, installed by hand meanwhile, is not a failure).
 *
 * @param pending - The pending install.
 * @param running - The version that runs now.
 */
export function silentInstallFailure(pending: { to: string }, running: string): boolean {
  return compareVersions(running, pending.to) < 0;
}

/**
 * Why a self-check failed, or undefined when it passed.
 *
 * @param r - The check's answers.
 * @param hubWasUp - Whether the hub link was up before the update (only then does a down link fail the check).
 * @returns A short English reason, or undefined.
 */
export function healthFailure(r: HealthResults, hubWasUp: boolean): string | undefined {
  if (!r.server) return "the server did not answer";
  if (!r.health) return "/api/health did not answer ok";
  if (!r.web) return "the web page did not load";
  if (!r.models) return "the model list did not answer";
  if (hubWasUp && r.hub !== true) return "the hub link did not come back";
  return undefined;
}

/** What a start does with the saved state. */
export type StartDecision = "none" | "check" | "rolled-back" | "not-installed";

/**
 * What to do at start: check the new version (it runs now), finish a rollback (the old version runs again), or drop
 * a pending install that never happened (the old version still runs).
 *
 * @param st - The saved state.
 * @param running - The version that runs now.
 */
export function startDecision(st: GuardState, running: string): StartDecision {
  if (st.rollingBack) return "rolled-back";
  if (!st.pending) return "none";
  return st.pending.to === running ? "check" : "not-installed";
}

/**
 * Whether the automatic update must skip this version (it failed its self-check here before).
 *
 * @param st - The saved state.
 * @param version - The offered version.
 */
export function isBadVersion(st: Pick<GuardState, "bad">, version: string | undefined): boolean {
  return !!version && st.bad.includes(version);
}

/**
 * Why the self-release waits: a version newer than the one that runs was rolled back, and no newer healthy version
 * has run since.
 *
 * @param st - The saved state.
 * @param running - The version that runs now.
 * @returns The reason (English), or undefined when the release may go on.
 */
export function releaseHoldReason(st: Pick<GuardState, "bad">, running: string): string | undefined {
  const newer = st.bad.filter((b) => compareVersions(b, running) >= 0).sort(compareVersions).pop();
  return newer ? `Update ${newer} was rolled back; the self-release waits for a version newer than it.` : undefined;
}

/** What the guard needs from KesherAI. */
export interface UpdateGuardDeps {
  /** The state file. */
  file: string;
  /** The version that runs now. */
  version: () => Promise<string>;
  /** One self-check. */
  probe: (needHub: boolean) => Promise<HealthResults>;
  /** Whether the hub link is up now (noted before an install). */
  hubUp: () => boolean;
  /** The previous version's installer kept on disk, if any. */
  previous: () => Promise<{ version: string; file: string } | undefined>;
  /** Runs an installer (restarts KesherAI). */
  reinstall: (file: string) => Promise<unknown>;
  /** Sends the one phone notification. */
  notify: (n: { title: string; body: string; path: string }) => Promise<unknown> | unknown;
  /** Tells the autonomy loop (the self-release pauses). */
  onRollback?: (r: RollbackRecord) => void;
  now?: () => number;
  windowMs?: number;
  everyMs?: number;
  /** Waits (tests pass a fast one). */
  sleep?: (ms: number) => Promise<void>;
}

/** The guard: notes installs, checks the version after the restart, and rolls a failed one back. */
export class UpdateGuard {
  private st: GuardState = { bad: [] };
  /** The check after this start: running, passed or failed (for the Updates card). */
  checking: "idle" | "running" | "passed" | "failed" = "idle";
  /** The version that runs (known after {@link onStart}). */
  private running?: string;

  /** @param d - The state file, the probe, the kept installer and the notifier. */
  constructor(private readonly d: UpdateGuardDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Reads the saved state (a missing or broken file starts clean). */
  async load(): Promise<GuardState> {
    try {
      const raw = JSON.parse(await readFile(this.d.file, "utf8")) as Partial<GuardState>;
      this.st = { ...raw, bad: Array.isArray(raw.bad) ? raw.bad.filter((v): v is string => typeof v === "string").slice(-20) : [] };
    } catch {
      this.st = { bad: [] };
    }
    return this.st;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.d.file), { recursive: true }).catch(() => undefined);
    await writeFileSafe(this.d.file, JSON.stringify(this.st, null, 1)).catch(() => undefined);
  }

  /** @returns The state for the Updates card (bad versions, last rollback, the check now). */
  view(): { bad: string[]; lastRollback?: RollbackRecord; lastOk?: GuardState["lastOk"]; lastNotInstalled?: NotInstalledRecord; checking: UpdateGuard["checking"] } {
    const st = this.st;
    return { bad: [...st.bad], ...(st.lastRollback ? { lastRollback: st.lastRollback } : {}), ...(st.lastOk ? { lastOk: st.lastOk } : {}), ...(st.lastNotInstalled ? { lastNotInstalled: st.lastNotInstalled } : {}), checking: this.checking };
  }

  /**
   * @param version - An offered version.
   * @returns Whether the automatic update must skip it.
   */
  isBad(version: string | undefined): boolean {
    return isBadVersion(this.st, version);
  }

  /**
   * @param running - The version that runs now.
   * @returns Why the self-release waits, or undefined.
   */
  releaseHold(running: string): string | undefined {
    return releaseHoldReason(this.st, running);
  }

  /** @returns Why the self-release waits now (the running version as {@link onStart} read it), or undefined. */
  releaseHoldNow(): string | undefined {
    return this.running ? releaseHoldReason(this.st, this.running) : undefined;
  }

  /**
   * Notes an install that is about to start, so the next start checks it. Call just before the installer runs.
   *
   * @param to - The version being installed (unknown: nothing is noted).
   */
  async beforeInstall(to: string | undefined): Promise<void> {
    if (!to) return;
    const from = await this.d.version();
    if (compareVersions(to, from) <= 0) return;
    this.st.pending = { from, to, at: this.now(), hubUp: this.d.hubUp() };
    await this.save();
  }

  /** The desktop app's note of an installer it started by itself (apps/desktop install-watch.ts), beside the state. */
  private get markFile(): string {
    return join(dirname(this.d.file), "install-started.json");
  }

  /** Reads and removes that note. */
  private async takeMark(): Promise<GuardState["pending"]> {
    const raw = await readFile(this.markFile, "utf8").then((t) => JSON.parse(t) as { from?: unknown; to?: unknown; at?: unknown }, () => undefined);
    await rm(this.markFile, { force: true }).catch(() => undefined);
    return typeof raw?.to === "string" ? { from: String(raw.from ?? ""), to: raw.to, at: Number(raw.at) || this.now(), hubUp: false } : undefined;
  }

  /**
   * At start: checks the new version within the window and rolls it back when the check fails; finishes a rollback
   * or drops an install that never happened.
   *
   * @returns The decision taken.
   */
  async onStart(): Promise<StartDecision> {
    await this.load();
    const running = await this.d.version();
    this.running = running;
    // An install nobody noted with beforeInstall (the kept installer of the automatic update): only its failure matters.
    const mark = await this.takeMark();
    if (mark && !this.st.pending && !this.st.rollingBack && silentInstallFailure(mark, running)) this.st.pending = mark;
    const decision = startDecision(this.st, running);
    if (decision === "rolled-back" || decision === "not-installed") {
      const pending = this.st.pending;
      delete this.st.rollingBack;
      delete this.st.pending;
      // The installer watchdog's last step: the app quits while the installer runs, so a silent failure (the installer
      // ended or quit without installing) is only seen here, when the old version starts again. Record it and tell.
      const failed = decision === "not-installed" && pending && silentInstallFailure(pending, running) ? pending : undefined;
      if (failed) this.st.lastNotInstalled = { from: running, to: failed.to, startedAt: failed.at, at: this.now() };
      await this.save();
      if (failed) await this.tellNotInstalled(running, failed.to);
    }
    if (decision !== "check") {
      // A healthy version newer than every bad one ends the hold by itself (releaseHoldReason); old entries stay listed.
      return decision;
    }
    const pending = this.st.pending!;
    this.checking = "running";
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()));
    const end = this.now() + (this.d.windowMs ?? HEALTH_WINDOW_MS);
    let reason: string | undefined = "the self-check did not run";
    for (;;) {
      const r = await this.d.probe(pending.hubUp).catch(() => ({ server: false, health: false, web: false, models: false }));
      reason = healthFailure(r, pending.hubUp);
      if (!reason || this.now() >= end) break;
      await sleep(this.d.everyMs ?? HEALTH_EVERY_MS);
    }
    if (!reason) {
      this.checking = "passed";
      delete this.st.pending;
      this.st.lastOk = { version: running, at: this.now() };
      // A later install that worked ends the "did not install" note.
      if (this.st.lastNotInstalled && !silentInstallFailure(this.st.lastNotInstalled, running)) delete this.st.lastNotInstalled;
      await this.save();
      return decision;
    }
    this.checking = "failed";
    await this.rollback(pending, reason);
    return decision;
  }

  /**
   * Notes an install that failed while this process still runs (the updater's watchdog told it: stuck, an error code,
   * or still the old version after the grace). The pending install is dropped, so the next start does not tell again
   * (the updater already sent the notification).
   */
  async installFailedNow(): Promise<void> {
    // Told already: the desktop app's note goes too, so the next start does not tell it again.
    await rm(this.markFile, { force: true }).catch(() => undefined);
    const pending = this.st.pending;
    if (!pending) return;
    delete this.st.pending;
    this.st.lastNotInstalled = { from: pending.from, to: pending.to, startedAt: pending.at, at: this.now() };
    await this.save();
  }

  /**
   * Tells the person (the one phone notification) that an update did not install and the old version still runs.
   *
   * @param running - The version that still runs.
   * @param to - The version that was meant to be installed.
   */
  private async tellNotInstalled(running: string, to: string): Promise<void> {
    await Promise.resolve(
      this.d.notify({
        title: bi(`העדכון ${to} לא הותקן`, `Update ${to} did not install`),
        body: bi(`KesherAI עדיין בגרסה ${running}. נסה שוב מהעדכונים.`, `KesherAI is still on ${running}. Try again from Updates.`),
        path: "#/updates",
      }),
    ).catch(() => undefined);
  }

  /** Marks the version bad, tells the phone and autonomy, and runs the previous installer when it is kept. */
  private async rollback(pending: NonNullable<GuardState["pending"]>, reason: string): Promise<void> {
    if (!this.st.bad.includes(pending.to)) this.st.bad = [...this.st.bad, pending.to].slice(-20);
    const prev = await this.d.previous().catch(() => undefined);
    const usable = prev && prev.version === pending.from && existsSync(prev.file) ? prev : undefined;
    const record: RollbackRecord = { from: pending.to, to: pending.from, at: this.now(), reason, reinstalled: !!usable };
    this.st.lastRollback = record;
    delete this.st.pending;
    if (usable) this.st.rollingBack = { from: pending.to, to: pending.from };
    await this.save();
    this.d.onRollback?.(record);
    await Promise.resolve(
      this.d.notify({
        title: bi(`העדכון ${pending.to} בוטל`, `Update ${pending.to} rolled back: ${reason}`),
        body: usable
          ? bi(`חוזר ל-${pending.from}; העדכון האוטומטי ידלג על ${pending.to}.`, `KesherAI goes back to ${pending.from}. The automatic update skips ${pending.to}.`)
          : bi("ההתקנה הקודמת לא נמצאה במחשב.", `The previous installer is not on this computer: KesherAI stays on ${pending.to}; reinstall ${pending.from} from Updates.`),
        path: "#/updates",
      }),
    ).catch(() => undefined);
    if (usable) {
      await this.d.reinstall(usable.file).catch(async (err: Error) => {
        delete this.st.rollingBack;
        record.reinstalled = false;
        record.reason = `${reason}; the previous installer did not start (${err.message.slice(0, 120)})`;
        await this.save();
      });
    }
  }
}
