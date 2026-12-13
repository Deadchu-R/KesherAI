/**
 * "Install when the computer is free": the update waits until nothing would be
 * cut off by the restart (no chat working, self-work not running, no download),
 * then installs by itself. Like an OS's "update outside active hours", but the
 * signal is KesherAI's own work instead of a clock. On by default; the choice is
 * kept in config (taskInbox.installWhenFree), so it is on again after the restart.
 *
 * A running game never holds an update (Roee 2026-12-08); game mode only keeps local models from loading.
 */

import type { UpdateDrain } from "./update-drain.js";

/** One chat's activity: what it does, and since when. */
export interface ChatActivity {
  status: "running" | "waiting";
  /** When it got this status (ms since 1970). */
  since: number;
}

/**
 * The chats that hold the install back: only the ones working now. A chat that waits for the user (a question, an
 * approval) runs nothing; the restart records it and "Continue what was running" brings it back, so it never holds
 * the update (found 2026-12-08: idle chats with an old unanswered card held the update for up to 6 hours and showed
 * as "running").
 * @param chats - Chat id to its activity.
 * @returns The ids of the chats that block.
 */
export function blockingChats(chats: Record<string, ChatActivity>): string[] {
  return Object.entries(chats)
    .filter(([, a]) => a.status === "running")
    .map(([id]) => id);
}

/** What is busy now; any of these holds the install back. */
export interface FreeState {
  /** Chats answering right now. */
  chats: number;
  /** Self-work is running a task. */
  selfWork: boolean;
  /** Downloads that are moving (downloading or queued). */
  downloads: number;
  /** An update is already being installed. */
  updating: boolean;
  /** Study model calls running (a summary, a quiz being written or graded). */
  study?: number;
  /** An inbox agent task (Antigravity / local) is running. */
  agentTask?: string;
  /** Engine editors compiling now (Unity's KesherLink says "compiling"/"reloading", an Unreal compile job runs). */
  engineBusy?: number;
  /** Local runs making a picture, video, music or 3D model (local-runs.ts). */
  localRuns?: number;
}

/** A ready update that found no free moment this long gives up until the next day (the drain ends, work goes on). */
export const GIVE_UP_MS = 6 * 3_600_000;
/** After an install this waiter started failed, the next try waits this long (the work goes on meanwhile). */
export const RETRY_AFTER_FAIL_MS = 3_600_000;

/**
 * What holds the install back, as short keys for the Updates card (chat, self-work, download, update, study, agent,
 * engine, local-run). Never a game.
 *
 * @param s - What is busy now.
 */
export function busyReasons(s: FreeState): string[] {
  return [
    ...(s.chats > 0 ? ["chat"] : []),
    ...(s.selfWork ? ["self-work"] : []),
    ...(s.downloads > 0 ? ["download"] : []),
    ...(s.updating ? ["update"] : []),
    ...(s.study ? ["study"] : []),
    ...(s.agentTask ? ["agent"] : []),
    ...(s.engineBusy ? ["engine"] : []),
    ...(s.localRuns ? ["local-run"] : []),
  ];
}

/**
 * The next local midnight after `now` (a give-up lasts until then).
 *
 * @param now - The time now (ms).
 */
export function nextDay(now: number): number {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

/** The waiter's memory of one wait: when it started, and until when it gave up. */
export interface WaitMemory {
  waitingSince?: number | undefined;
  gaveUpUntil?: number | undefined;
}

/**
 * One look's decision (pure, for the tests): install, keep waiting, give up for the day, or nothing to do.
 *
 * @param m - The wait so far (changed in place: the start of the wait, the give-up time).
 * @param now - The time now (ms).
 * @param ready - A version is ready.
 * @param free - The computer is free.
 * @param giveUpMs - How long a wait may last.
 */
export function waitStep(m: WaitMemory, now: number, ready: boolean, free: boolean, giveUpMs = GIVE_UP_MS): "idle" | "install" | "wait" | "give-up" | "paused" {
  if (m.gaveUpUntil !== undefined && now < m.gaveUpUntil) return "paused";
  m.gaveUpUntil = undefined;
  if (!ready) {
    m.waitingSince = undefined;
    return "idle";
  }
  if (free) {
    m.waitingSince = undefined;
    return "install";
  }
  m.waitingSince ??= now;
  if (now - m.waitingSince < giveUpMs) return "wait";
  m.waitingSince = undefined;
  m.gaveUpUntil = nextDay(now);
  return "give-up";
}

/** The longest one look may wait on a check; a hung check must never stop every later look. */
const LOOK_MS = 60_000;

/**
 * Settles with `work`, or rejects after `ms`.
 * @param work - The call.
 * @param ms - The longest wait.
 * @returns What `work` returned.
 */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
    timer.unref?.();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Whether the computer is free for a restart.
 * @param s - What is busy now.
 */
export function isFree(s: FreeState): boolean {
  return busyReasons(s).length === 0;
}

/** What the waiter needs from KesherAI. */
export interface InstallWhenFreeDeps {
  /** Reads what is busy now. */
  state: () => Promise<FreeState>;
  /** The longest one look waits on `state` or `available` (default 60 s). */
  lookMs?: number;
  /** Whether a newer version is ready to install. */
  available: () => Promise<boolean>;
  /** Installs it (restarts KesherAI). */
  apply: () => Promise<unknown>;
  /**
   * Called just before {@link apply}: writes the "Continue what was running" record (resume-board.ts), so work that
   * still runs (a helper, a sync; the free check does not wait for those) shows on the card after the update.
   */
  beforeApply?: () => Promise<unknown>;
  /** How often to look, in ms (default 30 s). */
  everyMs?: number;
  /** How often to ask whether a version is ready, in ms (default 5 min). */
  checkEveryMs?: number;
  /**
   * The shared drain flag: set while a version is ready and waits for a free moment, so no new agent run starts
   * (update-drain.ts). Absent: the old behaviour (only wait).
   */
  drain?: UpdateDrain;
  /** Called once when the drain lasted long (the phone gets "Update waiting for ..." with an "Install now" button). */
  onLongDrain?: () => Promise<unknown> | unknown;
  /**
   * Called at a free moment when no app update is ready (at most every {@link freeEveryMs}): the engine plugins in the
   * user's projects update then (component-updates.ts).
   */
  onFree?: () => Promise<unknown>;
  /** How often {@link onFree} may run (default 1 h). */
  freeEveryMs?: number;
  /** How long a wait may last before it gives up for the day (default {@link GIVE_UP_MS}). */
  giveUpMs?: number;
  /**
   * Whether the update hours allow an automatic install now (schedule-uses.ts `updatesAllowedNow`). Absent or true:
   * as before. False: the waiter does nothing and the drain is off, so work goes on; "Update now" is not asked.
   */
  allowed?: () => boolean;
  now?: () => number;
}

/** The waiter's state for the Updates card. */
export interface WhenFreeStatus {
  on: boolean;
  /** A version is ready and waits for a free moment since then (ms). */
  waitingSince?: number;
  /** It gave up for today; it tries again after this time (ms). */
  gaveUpUntil?: number;
  /** What held it back at the last look (busyReasons keys). */
  blockedBy: string[];
  /** The update hours are on and it is outside them: nothing installs by itself until they open. */
  outsideHours?: boolean;
  /** Why the last install it started failed (it tries again after {@link RETRY_AFTER_FAIL_MS}). */
  lastError?: string;
  /** Why the last tick did not install (e.g. "not-ready", "outside-hours", "busy", "gave-up", "paused"). */
  skipReason?: string;
}

/** Waits for a free moment and installs the ready update then. */
export class InstallWhenFree {
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastCheck = 0;
  private ready = false;
  private busy = false;
  private readonly wait: WaitMemory = {};
  private blockedBy: string[] = [];
  private lastFree = 0;
  /** True from the moment this waiter started an install until it fails (a restart ends it otherwise). */
  private applying = false;
  /** Why the last install this waiter started failed (shown on the Updates card). */
  private lastError: string | undefined;
  /** The last look found the update hours closed. */
  private outsideHours = false;
  /** Why the last tick did not install. */
  private skipReason: string | undefined;
  /**
   * @param deps - Reads what is busy, whether a version is ready, and installs it.
   */
  constructor(private readonly deps: InstallWhenFreeDeps) {}

  /** Whether it is waiting now. */
  get on(): boolean {
    return !!this.timer;
  }

  /**
   * Turns waiting on or off. Turning it on looks once right away.
   * @param on - True to wait for a free moment and install.
   */
  set(on: boolean): void {
    if (!on) return this.stop();
    if (this.timer) return;
    this.lastCheck = 0;
    this.ready = false;
    this.timer = setInterval(() => void this.tick(), this.deps.everyMs ?? 30_000);
    this.timer.unref?.();
    void this.tick();
  }

  /** @returns The state for the Updates card ("waiting for a free moment", "gave up for today"). */
  status(): WhenFreeStatus {
    return {
      on: this.on,
      ...(this.wait.waitingSince !== undefined ? { waitingSince: this.wait.waitingSince } : {}),
      ...(this.wait.gaveUpUntil !== undefined && this.now() < this.wait.gaveUpUntil ? { gaveUpUntil: this.wait.gaveUpUntil } : {}),
      blockedBy: [...this.blockedBy],
      ...(this.outsideHours ? { outsideHours: true } : {}),
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
      ...(this.skipReason !== undefined ? { skipReason: this.skipReason } : {}),
    };
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /**
   * The install this waiter started failed before the app restarted (the download, the fingerprint, or the window
   * refused the installer; updates.ts `onApplyFailed`). Without this the drain stayed on and the waiter stopped, so no
   * new task started until KesherAI was restarted by hand. Now the drain ends, and the wait starts again after
   * {@link RETRY_AFTER_FAIL_MS}, so a failure that repeats does not download the installer every 30 seconds.
   * Does nothing for an install this waiter did not start (the "Update now" button).
   *
   * @param error - The error text.
   */
  applyFailed(error: string): void {
    if (!this.applying) return;
    this.applying = false;
    this.lastError = error.slice(0, 500);
    this.wait.waitingSince = undefined;
    this.wait.gaveUpUntil = this.now() + RETRY_AFTER_FAIL_MS;
    this.deps.drain?.end();
    this.set(true);
  }

  /** Stops waiting (and lets new runs start again). */
  stop(): void {
    this.halt();
    this.deps.drain?.end();
  }

  private halt(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * One look: installs if a version is ready and the computer is free.
   * @returns True when it started the install.
   */
  async tick(): Promise<boolean> {
        if (this.busy || !this.timer) {
          this.skipReason = "busy";
          return false;
        }
        this.busy = true;
        try {
          if (!this.ready || Date.now() - this.lastCheck > (this.deps.checkEveryMs ?? 300_000)) {
            this.lastCheck = Date.now();
            this.ready = await within(this.deps.available(), this.deps.lookMs ?? LOOK_MS).catch(() => false);
          }
          const drain = this.deps.drain;
          // Outside the update hours nothing installs by itself and nothing drains: work goes on until the hours open.
          this.outsideHours = this.deps.allowed ? !this.deps.allowed() : false;
          if (this.outsideHours) {
            this.wait.waitingSince = undefined;
            this.blockedBy = [];
            this.skipReason = "outside-hours";
            drain?.end(true);
            return false;
          }
          const freeDue = !!this.deps.onFree && this.now() - this.lastFree >= (this.deps.freeEveryMs ?? 3_600_000);
          // What is busy is read only when it matters (a ready version, or the plugins' turn), to keep the look light.
          const paused = this.wait.gaveUpUntil !== undefined && this.now() < this.wait.gaveUpUntil;
          this.blockedBy = (this.ready && !paused) || freeDue ? busyReasons(await within(this.deps.state(), this.deps.lookMs ?? LOOK_MS)) : [];
          const step = waitStep(this.wait, this.now(), this.ready, this.blockedBy.length === 0, this.deps.giveUpMs);
          // A ready version drains: running work finishes, nothing new starts (so a free moment comes). Gave up: work goes on.
          if (step === "wait" || step === "install") drain?.begin();
          else drain?.end();
          if (step === "idle" && freeDue && this.blockedBy.length === 0) {
            this.lastFree = this.now();
            await this.deps.onFree?.().catch(() => undefined);
          }
          if (step !== "install") {
            this.skipReason = step === "paused" ? "gave-up" : step === "wait" ? "busy" : step === "idle" ? "not-ready" : step;
            if (step === "wait" && drain?.takeLongNotice()) await Promise.resolve(this.deps.onLongDrain?.()).catch(() => undefined);
            return false;
          }
          this.skipReason = undefined;
          // The drain stays on until the restart: no run may slip in between this look and the install.
          this.halt();
          await this.deps.beforeApply?.().catch(() => undefined);
          this.applying = true;
          this.lastError = undefined;
          try {
            await this.deps.apply();
          } catch (err) {
            // Could not start the install (no room, nothing to install): work goes on and the wait comes back later.
            this.applyFailed((err as Error)?.message ?? String(err));
            return false;
          }
          return true;
        } catch {
          this.skipReason = "error";
          if (!this.timer) this.deps.drain?.end();
          return false;
        } finally {
          this.busy = false;
        }
      }
}
