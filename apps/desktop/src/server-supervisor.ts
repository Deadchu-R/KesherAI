/**
 * Keeps KesherAI's local server running in its own process (server-host.ts), so the windows never freeze while the
 * server does heavy work (Windows showed a white "Not responding" window, then "signal timeout", when the server ran
 * inside the window process).
 *
 * The supervisor:
 * - starts the server process and waits until it says "ready" and `/api/health` answers;
 * - sends a heartbeat over the message bridge; a process that does not answer for a long time is restarted;
 * - restarts a process that ended, with a growing pause between tries (1 s, 2 s, 4 s ... at most 30 s);
 * - writes `[perf] server: ...` lines for every start, exit and restart.
 *
 * The first start has its own result: when the process never became healthy, the caller falls back to running the
 * server in the window process as before (main.ts). A process that keeps crashing later (3 times in 2 minutes, or 5
 * failed restarts in a row) is given up for this run: `gaveUp` tells the caller, which then also runs the server in
 * the window process. No Electron import here, so the tests drive it with fakes.
 */
import type { IpcBridge } from "./ipc-bridge.js";

/** One running server process, as the supervisor sees it. */
export interface ServerChild {
  /** The process id, when known (for the log). */
  pid?: number;
  /** The message bridge to it. */
  bridge: IpcBridge;
  /** Calls `fn` once when the process ends. */
  onExit(fn: (code: number | null) => void): void;
  /** Ends the process at once. */
  kill(): void;
}

/** What the supervisor needs from the outside world (Electron and fetch in the app, fakes in the tests). */
export interface SupervisorDeps {
  /** Starts a new server process (its bridge handlers already in place). */
  spawn(): ServerChild;
  /** Whether the server at `url` answers `/api/health` now. */
  health(url: string): Promise<boolean>;
  /** One line for main.log. */
  log(line: string): void;
  /** Milliseconds now. */
  now?(): number;
  /** Waits `ms`. */
  sleep?(ms: number): Promise<void>;
  /** Repeating timer (the heartbeat). */
  every?(fn: () => void, ms: number): () => void;
}

/** The supervisor's timings; the defaults suit the app, the tests pass small ones. */
export interface SupervisorOptions {
  /** The first start must say it is alive ("starting") and be healthy within this (else the caller falls back). Default 15 s. */
  startTimeoutMs: number;
  /** A process that said "starting" (its code runs, it loads the data) may take this long in all. Default 60 s. */
  aliveTimeoutMs: number;
  /** A restart may take longer (a big data folder, a busy computer). Default 60 s. */
  restartTimeoutMs: number;
  /** How often the heartbeat asks. Default 10 s. */
  heartbeatMs: number;
  /** How long one heartbeat waits. Default 5 s. */
  heartbeatTimeoutMs: number;
  /** Heartbeats missed in a row before the process is restarted. Default 6 (about a minute). */
  maxMisses: number;
  /** The first pause before a restart. Default 1 s. */
  backoffFirstMs: number;
  /** The longest pause before a restart. Default 30 s. */
  backoffMaxMs: number;
  /** A process up this long resets the pause to the first one. Default 60 s. */
  stableMs: number;
  /** Crashes (a running process ended, or a restart failed) within {@link SupervisorOptions.crashWindowMs} before giving up. Default 3. */
  crashLimit: number;
  /** The window the crashes are counted in. Default 2 minutes. */
  crashWindowMs: number;
  /** Failed restarts in a row before giving up, however slowly they failed. Default 5. */
  maxFailedRestarts: number;
  /** How long a process that was ended may take to really end (its port is free after it). Default 5 s. */
  exitWaitMs: number;
  /** How often `/api/health` is asked while waiting. Default 250 ms. */
  healthPollMs: number;
  /** A heartbeat slower than this is written to the log (the server's event loop was blocked). Default 1 s. */
  slowBeatMs: number;
}

/** The default timings. */
export const SUPERVISOR_DEFAULTS: SupervisorOptions = {
  startTimeoutMs: 15_000,
  aliveTimeoutMs: 60_000,
  restartTimeoutMs: 60_000,
  heartbeatMs: 10_000,
  heartbeatTimeoutMs: 5_000,
  maxMisses: 6,
  backoffFirstMs: 1_000,
  backoffMaxMs: 30_000,
  stableMs: 60_000,
  crashLimit: 3,
  crashWindowMs: 120_000,
  maxFailedRestarts: 5,
  exitWaitMs: 5_000,
  healthPollMs: 250,
  slowBeatMs: 1_000,
};

/**
 * The pause before restart number `n` (0 = the first restart).
 *
 * @param n - How many restarts in a row failed or died quickly.
 * @param o - The first and longest pause.
 * @returns Milliseconds.
 */
export function backoffMs(n: number, o: Pick<SupervisorOptions, "backoffFirstMs" | "backoffMaxMs"> = SUPERVISOR_DEFAULTS): number {
  return Math.min(o.backoffMaxMs, o.backoffFirstMs * 2 ** Math.max(0, Math.min(n, 20)));
}

/** What the supervisor tells the app. */
export interface SupervisorEvents {
  /** A server process is ready at `url` (the first start and every restart). */
  ready?(url: string, child: ServerChild): void;
  /** The server process is gone or stuck; a restart follows. */
  down?(reason: string): void;
  /** The process crashed again and again: no more restarts in this run (the caller runs the server another way). */
  gaveUp?(reason: string): void;
}

/** Runs and watches the server process. */
export class ServerSupervisor {
  private readonly o: SupervisorOptions;
  private current: ServerChild | undefined;
  private url: string | undefined;
  private stopping = false;
  private failures = 0;
  private upSince = 0;
  private stopBeat: (() => void) | undefined;
  private restarting = false;
  /** When the recent crashes happened (for the crash limit). */
  private crashes: number[] = [];

  /**
   * @param deps - Process start, health check, log and timers.
   * @param events - Ready and down callbacks.
   * @param options - Timings (defaults: {@link SUPERVISOR_DEFAULTS}).
   */
  constructor(
    private readonly deps: SupervisorDeps,
    private readonly events: SupervisorEvents = {},
    options: Partial<SupervisorOptions> = {},
  ) {
    this.o = { ...SUPERVISOR_DEFAULTS, ...options };
  }

  /** The running process, if any. */
  get child(): ServerChild | undefined {
    return this.current;
  }

  /** The server's address once it was ready. */
  get address(): string | undefined {
    return this.url;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : new Promise((r) => setTimeout(r, ms));
  }

  /**
   * The first start. Never throws.
   *
   * @returns The server's address, or the reason it did not become healthy (the caller then falls back).
   */
  async start(): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    const t0 = this.now();
    const r = await this.launch(this.o.startTimeoutMs);
    if (!r.ok) {
      this.deps.log(`[perf] server: separate process did not become healthy (${r.reason}) after ${this.now() - t0} ms`);
      return r;
    }
    this.deps.log(`[perf] server: separate process ready in ${this.now() - t0} ms (pid ${this.current?.pid ?? "?"})`);
    return r;
  }

  /**
   * Starts one process and waits for it to be healthy; on failure it is ended.
   *
   * @param timeoutMs - How long it may take.
   */
  private async launch(timeoutMs: number): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    let child: ServerChild;
    try {
      child = this.deps.spawn();
    } catch (err) {
      return { ok: false, reason: `could not start: ${(err as Error).message}` };
    }
    this.current = child;
    const t0 = this.now();
    let deadline = t0 + timeoutMs;
    let exited: number | null | undefined;
    let readyUrl: string | undefined;
    let failed: string | undefined;
    let healthy = false;
    child.onExit((code) => {
      exited = code;
      // Before it was healthy, an exit is only a failed start (launch's caller decides what follows).
      if (healthy && this.current === child) this.exited(child, code);
    });
    const stopReady = child.bridge.on<{ url?: string }>("ready", (p) => {
      if (typeof p?.url === "string") readyUrl = p.url;
    });
    const stopFail = child.bridge.on<{ error?: string }>("failed", (p) => {
      failed = p?.error ?? "the server could not start";
    });
    // Alive and loading (a big data folder can take longer than the first wait): it may take up to aliveTimeoutMs.
    const stopAlive = child.bridge.on("starting", () => {
      deadline = Math.max(deadline, t0 + this.o.aliveTimeoutMs);
    });
    try {
      while (this.now() < deadline) {
        if (exited !== undefined) return { ok: false, reason: `exited with code ${exited}` };
        if (failed) break;
        if (readyUrl && (await this.deps.health(readyUrl).catch(() => false))) {
          // The app quits while a restart was starting: this process is not used.
          if (this.stopping) break;
          healthy = true;
          this.url = readyUrl;
          this.upSince = this.now();
          this.beat(child);
          this.events.ready?.(readyUrl, child);
          return { ok: true, url: readyUrl };
        }
        await this.sleep(this.o.healthPollMs);
      }
    } finally {
      stopReady();
      stopFail();
      stopAlive();
    }
    // Not healthy in time (or it said it failed): this process is not used.
    if (this.current === child) this.current = undefined;
    child.bridge.close();
    if (exited === undefined) {
      // Wait until it really ended, so its port is free for the next try or the in-process server.
      const gone = new Promise<void>((resolve) => child.onExit(() => resolve()));
      child.kill();
      await Promise.race([gone, this.sleep(this.o.exitWaitMs)]);
    }
    if (this.stopping) return { ok: false, reason: "the app is quitting" };
    return { ok: false, reason: failed ?? (readyUrl ? "/api/health did not answer" : "it never said it was ready") };
  }

  /** The heartbeat: a ping over the bridge; too many missed in a row restarts the process. */
  private beat(child: ServerChild): void {
    this.stopBeat?.();
    let misses = 0;
    let inFlight = false;
    const tick = () => {
      if (inFlight || this.current !== child || this.stopping) return;
      inFlight = true;
      const t = this.now();
      void child.bridge.request("ping", undefined, { timeoutMs: this.o.heartbeatTimeoutMs }).then(
        () => {
          const took = this.now() - t;
          if (took >= this.o.slowBeatMs) this.deps.log(`[perf] server: heartbeat answered in ${took} ms (its event loop was busy)`);
          misses = 0;
        },
        () => {
          misses++;
          this.deps.log(`[perf] server: heartbeat missed (${misses}/${this.o.maxMisses})`);
          if (misses >= this.o.maxMisses && this.current === child && !this.stopping) {
            this.deps.log(`[perf] server: not answering for about ${Math.round((misses * this.o.heartbeatMs) / 1000)} s, restarting it`);
            child.kill();
          }
        },
      ).finally(() => {
        inFlight = false;
      });
    };
    const every = this.deps.every ?? ((fn: () => void, ms: number) => {
      const h = setInterval(fn, ms);
      h.unref?.();
      return () => clearInterval(h);
    });
    this.stopBeat = every(tick, this.o.heartbeatMs);
  }

  /** The running process ended: restart it (unless the app is quitting). */
  private exited(child: ServerChild, code: number | null): void {
    this.stopBeat?.();
    this.stopBeat = undefined;
    child.bridge.close();
    this.current = undefined;
    if (this.stopping) return;
    const upFor = this.upSince ? this.now() - this.upSince : 0;
    this.deps.log(`[perf] server: process ended (code ${code ?? "none"}) after ${Math.round(upFor / 1000)} s; restarting`);
    this.events.down?.(`exited with code ${code ?? "none"}`);
    if (upFor >= this.o.stableMs) this.failures = 0;
    if (this.crashed()) return this.giveUp(`ended ${this.crashes.length} times in ${Math.round(this.o.crashWindowMs / 1000)} s`);
    void this.restartLoop();
  }

  /** Notes one crash; true when the crash limit is reached. */
  private crashed(): boolean {
    const now = this.now();
    this.crashes = [...this.crashes.filter((t) => now - t < this.o.crashWindowMs), now];
    return this.crashes.length >= this.o.crashLimit;
  }

  /** No more restarts in this run: the caller runs the server another way. */
  private giveUp(reason: string): void {
    this.stopping = true;
    this.stopBeat?.();
    this.stopBeat = undefined;
    this.deps.log(`[perf] server: separate process gave up (${reason}); no more restarts in this run`);
    this.events.gaveUp?.(reason);
  }

  /** Restarts until a process is healthy again (or the app quits), with a growing pause. */
  private async restartLoop(): Promise<void> {
    if (this.restarting) return;
    this.restarting = true;
    let failedInRow = 0;
    try {
      while (!this.stopping) {
        const wait = backoffMs(this.failures, this.o);
        this.failures++;
        await this.sleep(wait);
        if (this.stopping) return;
        const t0 = this.now();
        // The new process owns the exit handler from here; an exit during launch is a failed try.
        const r = await this.launch(this.o.restartTimeoutMs);
        if (r.ok) {
          this.deps.log(`[perf] server: restarted in ${this.now() - t0} ms after a ${wait} ms pause (pid ${this.current?.pid ?? "?"})`);
          return;
        }
        if (this.stopping) return;
        this.deps.log(`[perf] server: restart failed (${r.reason})`);
        failedInRow++;
        if (this.crashed() || failedInRow >= this.o.maxFailedRestarts) return this.giveUp(`restart failed ${failedInRow} times in a row (${r.reason})`);
      }
    } finally {
      this.restarting = false;
    }
  }

  /**
   * Restarts the server process on purpose (an "update in parts" was swapped in): asks it to close, waits until it
   * ended, and starts a new one at once. Not counted as a crash; a new process that does not become healthy is
   * restarted the usual way (the shell then rolls the parts back, parts-active.ts).
   *
   * @param reason - For the log.
   * @param graceMs - How long the old process may take to close.
   * @returns Whether the new process became healthy.
   */
  async recycle(reason: string, graceMs = 8_000): Promise<boolean> {
    const child = this.current;
    if (!child || this.stopping || this.restarting) return false;
    this.restarting = true;
    try {
      this.deps.log(`[perf] server: restarting the server process (${reason})`);
      this.stopBeat?.();
      this.stopBeat = undefined;
      // Taken off first, so its exit is not seen as a crash.
      this.current = undefined;
      let done = false;
      const gone = new Promise<void>((resolve) => child.onExit(() => {
        done = true;
        resolve();
      }));
      await Promise.race([child.bridge.request("shutdown", undefined, { timeoutMs: graceMs }).catch(() => undefined), gone]);
      if (!done) await Promise.race([gone, this.sleep(Math.min(2_000, graceMs))]);
      if (!done) {
        child.kill();
        await Promise.race([gone, this.sleep(this.o.exitWaitMs)]);
      }
      child.bridge.close();
      if (this.stopping) return false;
      this.events.down?.(reason);
      const r = await this.launch(this.o.restartTimeoutMs);
      if (r.ok) return true;
      this.deps.log(`[perf] server: the restarted process did not become healthy (${r.reason})`);
    } finally {
      this.restarting = false;
    }
    if (!this.stopping) void this.restartLoop();
    return false;
  }

  /**
   * Stops the server for good (the app quits): asks it to close, then ends it.
   *
   * @param graceMs - How long it may take to close (saving chats, closing tunnels).
   */
  async stop(graceMs = 8_000): Promise<void> {
    this.stopping = true;
    this.stopBeat?.();
    const child = this.current;
    if (!child) return;
    let done = false;
    const gone = new Promise<void>((resolve) => child.onExit(() => {
      done = true;
      resolve();
    }));
    await Promise.race([child.bridge.request("shutdown", undefined, { timeoutMs: graceMs }).catch(() => undefined), gone]);
    if (!done) await Promise.race([gone, this.sleep(Math.min(2_000, graceMs))]);
    if (!done) child.kill();
    child.bridge.close();
    this.current = undefined;
  }
}
