/**
 * The pool of small dedicated models on the processor (Roee, 27.11; docs/research/r-20261127-04.md): the watchdog, the
 * translator, embeddings and (later) the hub's task chat share one CPU budget instead of each starting its own
 * llama.cpp when it likes.
 *
 * This file is the scheduler only; the engine comes in as a {@link PoolEngine} (server/build-cpu-pool.ts gives
 * llama.cpp's router mode or one instance per role; tests give a fake). What it decides:
 * - at most `maxGenerating` jobs at once; the rest wait in a queue ordered by role (chat > watchdog > translator >
 *   embeddings), first come first served inside a role;
 * - threads: the physical cores less two, split among the jobs that may run at once, fixed when a model loads;
 * - while a game runs, background roles wait and the interactive one loads with half the threads;
 * - a RAM budget: a model that does not fit waits until idle ones are unloaded (lowest role first), and is refused when
 *   it can never fit;
 * - each role is unloaded after its own idle minutes (0 keeps it loaded);
 * - the memory counted is the process's real one when the engine reports it (Roee, 7.12: a 1.8 GB model held 7.3 GB),
 *   and a role that holds far more than its model is unloaded once it is idle ({@link CpuPool.enforceBudget}).
 */
import { basename } from "node:path";

/**
 * The jobs the pool runs, highest priority first. `gate` is the chat gate's small model (gate/chat-gate.ts): it sorts
 * each chat message and answers quick ones, so the user waits on it first of all.
 */
export const CPU_ROLES = ["gate", "chat", "watchdog", "translator", "embeddings"] as const;
/** One of {@link CPU_ROLES}. */
export type CpuRole = (typeof CPU_ROLES)[number];

/**
 * The shortest idle time (minutes) before a CPU model is unloaded. Was 10 (a 1-minute idle reloaded the model for every
 * watchdog check); Roee (7.12) wants models off unless a job needs them, so 1 is allowed and the defaults choose.
 */
export const MIN_IDLE_MINUTES = 1;

/**
 * How much more than its estimate a loaded model may hold before it counts as swollen (a prompt cache or extra slots):
 * half again plus this many MB.
 */
export const SWOLLEN_EXTRA_MB = 512;

/**
 * An idle setting with the floor applied: 0 stays 0 (never unload), anything else is at least the floor.
 *
 * @param minutes - The setting.
 * @param floor - The shortest allowed ({@link MIN_IDLE_MINUTES}; the watchdog keeps {@link WATCHDOG_MIN_IDLE}).
 */
export function idleWithFloor(minutes: number, floor = MIN_IDLE_MINUTES): number {
  return minutes > 0 ? Math.max(floor, minutes) : 0;
}

/** The watchdog checks a run every few minutes: under 10 idle minutes it reloaded its model for every check. */
export const WATCHDOG_MIN_IDLE = 10;

/** Roles the user waits on; all others are background work and wait while a game runs. */
const INTERACTIVE = new Set<CpuRole>(["gate", "chat"]);

/** What a role loads. */
export interface RoleSpec {
  /** The GGUF file. */
  file: string;
  /** Memory it takes while loaded (MB): the file plus its context. */
  ramMb: number;
  /** An embedding model (the engine starts it with `--embedding`). */
  embeddings?: boolean;
  /** The most threads it may use (a role's own setting, e.g. `gate.threads`); the pool's share when unset. */
  threads?: number;
}

/** What the pool needs from the engine that runs the models. */
export interface PoolEngine {
  /** Loads a role's model with this many threads (never on the graphics card). */
  load(role: CpuRole, spec: RoleSpec, threads: number): Promise<void>;
  /** Unloads it (frees its memory). */
  unload(role: CpuRole): Promise<void>;
}

/** The pool's settings (config `cpuPool`). */
export interface PoolSettings {
  /** Jobs generating at the same time (1–4). */
  maxGenerating: number;
  /** The memory all loaded models may take together (MB). */
  ramBudgetMb: number;
  /** Idle minutes per role before its model is unloaded (0 keeps it loaded). */
  idleMinutes: Record<CpuRole, number>;
}

/** Given to a job: reports how many tokens it made, for the tokens-per-second figure. */
export interface JobContext {
  report(tokens: number): void;
}

/** The pieces of {@link CpuPool}. */
export interface CpuPoolDeps {
  engine: PoolEngine;
  /** What a role loads, or undefined when its model is not on this computer. */
  spec: (role: CpuRole) => RoleSpec | undefined | Promise<RoleSpec | undefined>;
  settings: () => PoolSettings;
  /** The processor's physical cores. */
  cores: number;
  now?: () => number;
  /** Timer functions (tests pass fakes). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  log?: (line: string) => void;
  /** A loaded role's real memory now (its process's RSS, MB), when the engine can read it. */
  rssMb?: (role: CpuRole) => number | undefined;
}

/** One role as the PC Health card shows it. */
export interface RoleStatus {
  role: CpuRole;
  /** The model file's name (no folder), when known. */
  model?: string;
  state: "unloaded" | "loading" | "loaded" | "running";
  threads?: number;
  /** The estimate it was loaded with (MB). */
  ramMb?: number;
  /** Its process's real memory (MB), when read. */
  rssMb?: number;
  /** When its model was loaded (ms since 1970). */
  since?: number;
  /** Tokens a second of its last job, when it reported tokens. */
  tps?: number;
  /** Jobs waiting for it. */
  queued: number;
}

/** The whole pool as the PC Health card shows it. */
export interface PoolStatus {
  roles: RoleStatus[];
  running: number;
  maxGenerating: number;
  ramUsedMb: number;
  ramBudgetMb: number;
  threadsBudget: number;
  /** A game runs: background roles wait. */
  playing: boolean;
  /** The processor's limits: `half` = every model uses half its threads, `pause` = no new job starts. */
  throttle: "none" | "half" | "pause";
  /** The full game mode: every model is unloaded and no job runs until the game ends. */
  stopped: boolean;
  /** The roles that still work while `stopped` (the light profile's "chat on the small model"); empty otherwise. */
  keep: CpuRole[];
}

interface Loaded {
  spec: RoleSpec;
  threads: number;
  ready: Promise<void>;
  loading: boolean;
  busy: number;
  lastUsed: number;
  /** When it started loading. */
  since: number;
  timer?: unknown;
}

interface Waiting {
  role: CpuRole;
  spec: RoleSpec;
  seq: number;
  start: () => void;
  fail: (e: Error) => void;
}

/** The scheduler; see the file's comment. */
export class CpuPool {
  private readonly loaded = new Map<CpuRole, Loaded>();
  private queue: Waiting[] = [];
  private running = 0;
  private seq = 0;
  private playing = false;
  /** The guard's processor stage: half the threads first, then no new jobs. */
  private pressure: "none" | "half" | "pause" = "none";
  /** The full game mode: nothing loaded, nothing runs. */
  private stopped = false;
  /** The roles the full game mode leaves running (see {@link setStopped}). */
  private keep = new Set<CpuRole>();
  private readonly tps = new Map<CpuRole, number>();
  private readonly known = new Map<CpuRole, RoleSpec>();

  /** @param d - The engine, the model per role, the settings, the cores and the clock. */
  constructor(private readonly d: CpuPoolDeps) {}

  /** Threads all jobs share: the physical cores less two (for the system and the game), at least one. */
  get threadsBudget(): number {
    return Math.max(1, Math.floor(this.d.cores) - 2);
  }

  /**
   * The threads a role's model loads with now.
   *
   * @param role - The role.
   */
  threadsFor(role: CpuRole): number {
    const each = Math.max(1, Math.floor(this.threadsBudget / Math.max(1, this.max())));
    const half = this.pressure !== "none" || (this.playing && INTERACTIVE.has(role));
    const n = half ? Math.max(1, Math.floor(each / 2)) : each;
    const cap = this.known.get(role)?.threads;
    return cap && cap > 0 ? Math.max(1, Math.min(cap, n)) : n;
  }

  /** Whether no job may start now (the processor at its limit). */
  private get blocked(): boolean {
    return this.pressure === "pause";
  }

  /** Whether the full game mode holds this role's jobs and keeps its model unloaded. */
  private heldByGame(role: CpuRole): boolean {
    return this.stopped && !this.keep.has(role);
  }

  /** Unloads idle models whose thread count no longer fits (they load again with the new count). */
  private retune(why: string): void {
    for (const [role, l] of this.loaded) if (!l.busy && !l.loading && l.threads !== this.threadsFor(role)) void this.release(role, why);
  }

  /**
   * The processor's stage from the guard (gpu-guard.ts `cpuStage`): `slow` halves every model's threads, `hold` stops new
   * jobs (running ones finish), `ok` is normal. Slowing comes first, so the processor gets a chance to cool before it stops.
   *
   * @param stage - The stage.
   */
  setPressure(stage: "ok" | "slow" | "hold"): void {
    const next = stage === "ok" ? "none" : stage === "slow" ? "half" : "pause";
    if (next === this.pressure) return;
    this.pressure = next;
    this.retune(next === "none" ? "the processor cooled down" : "the processor is at its limit");
    this.pump();
  }

  /**
   * The full game mode: every model is unloaded (a running job's model when it ends) and no job starts until it is off.
   *
   * @param on - True while a game runs and the light profile frees the CPU models.
   * @param keep - Roles that go on working while it is on (the chat on the small model); called again it changes them.
   * @returns The roles that were unloaded now.
   */
  async setStopped(on: boolean, keep: readonly CpuRole[] = []): Promise<CpuRole[]> {
    const same = keep.length === this.keep.size && keep.every((r) => this.keep.has(r));
    if (on === this.stopped && (!on || same)) return [];
    this.stopped = on;
    this.keep = new Set(on ? keep : []);
    if (!on) {
      this.pump();
      return [];
    }
    this.pump();
    const idle = [...this.loaded].filter(([r, l]) => !l.busy && !this.keep.has(r)).map(([r]) => r);
    await Promise.all(idle.map((r) => this.release(r, "game mode")));
    return idle;
  }

  /** Whether anything is loaded or waiting (the caller polls the game watch only then). */
  get active(): boolean {
    return this.loaded.size > 0 || this.queue.length > 0;
  }

  /**
   * A game started or ended. Started: background jobs wait, idle models whose threads no longer fit are unloaded
   * (they load again with the new count). Ended: the waiting jobs go on.
   *
   * @param on - Whether a game runs now.
   */
  setPlaying(on: boolean): void {
    if (on === this.playing) return;
    this.playing = on;
    this.retune(on ? "a game started" : "the game ended");
    this.pump();
  }

  /**
   * Runs one job on a role's model: waits for its turn, loads the model when needed, then calls `job`.
   *
   * @param role - Which model.
   * @param job - The work (talks to the engine itself); it may report its tokens.
   * @param signal - Aborts while it still waits.
   * @returns The job's result.
   */
  async run<T>(role: CpuRole, job: (ctx: JobContext) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const spec = await this.d.spec(role);
    if (!spec) throw new Error(`No ${role} model on this computer.`);
    this.known.set(role, spec);
    if (spec.ramMb > this.d.settings().ramBudgetMb) throw new Error(`The ${role} model needs ${Math.round(spec.ramMb)} MB, more than the CPU models' memory budget (${this.d.settings().ramBudgetMb} MB).`);
    signal?.throwIfAborted();
    await new Promise<void>((start, fail) => {
      const w: Waiting = { role, spec, seq: this.seq++, start, fail };
      this.queue.push(w);
      signal?.addEventListener("abort", () => {
        const i = this.queue.indexOf(w);
        if (i >= 0) {
          this.queue.splice(i, 1);
          fail(new Error("Cancelled while waiting for the CPU."));
        }
      }, { once: true });
      this.pump();
    });
    // pump() counted the job as running and made (or found) the loaded entry.
    const l = this.loaded.get(role)!;
    const now = this.d.now ?? Date.now;
    let tokens = 0;
    try {
      await l.ready;
      const t0 = now();
      const out = await job({ report: (n) => void (tokens += n) });
      const secs = (now() - t0) / 1000;
      if (tokens > 0 && secs > 0) this.tps.set(role, Math.round((tokens / secs) * 10) / 10);
      return out;
    } finally {
      this.running--;
      l.busy--;
      l.lastUsed = now();
      if (this.loaded.get(role) === l) this.scheduleIdle(role, l);
      // The full game mode started while it ran: its model goes now.
      if (this.heldByGame(role) && this.loaded.get(role) === l && !l.busy) void this.release(role, "game mode");
      this.pump();
    }
  }

  /** The jobs allowed at once. */
  private max(): number {
    return Math.min(4, Math.max(1, Math.round(this.d.settings().maxGenerating)));
  }

  /** Memory the loaded models take (MB). */
  private ramUsed(): number {
    let mb = 0;
    for (const [role, l] of this.loaded) mb += this.memOf(role, l);
    return mb;
  }

  /** A loaded role's memory: its real RSS when read and larger than the estimate, else the estimate. */
  private memOf(role: CpuRole, l: Loaded): number {
    return Math.max(l.spec.ramMb, (!l.loading && this.d.rssMb?.(role)) || 0);
  }

  /**
   * Holds the budget to the real memory (call it after the processes' memory was read): an idle role that holds far
   * more than its model ({@link SWOLLEN_EXTRA_MB}) is unloaded, then idle roles (lowest first) while the total is over
   * the budget. A busy role is never cut off.
   *
   * @returns The roles unloaded.
   */
  async enforceBudget(): Promise<CpuRole[]> {
    const out: CpuRole[] = [];
    const idle = () => [...this.loaded].filter(([, l]) => !l.busy && !l.loading);
    for (const [role, l] of idle()) {
      const real = this.d.rssMb?.(role);
      if (real !== undefined && real > l.spec.ramMb * 1.5 + SWOLLEN_EXTRA_MB) {
        out.push(role);
        await this.release(role, `it held ${Math.round(real)} MB, far more than its ${Math.round(l.spec.ramMb)} MB`);
      }
    }
    const budget = this.d.settings().ramBudgetMb;
    const order = idle().sort(([a, x], [b, y]) => CPU_ROLES.indexOf(b) - CPU_ROLES.indexOf(a) || x.lastUsed - y.lastUsed);
    for (const [role] of order) {
      if (this.ramUsed() <= budget) break;
      out.push(role);
      await this.release(role, `the CPU models use more than the ${budget} MB budget`);
    }
    return out;
  }

  /** Starts every waiting job that may start now, in priority order. */
  private pump(): void {
    const rank = (r: CpuRole) => CPU_ROLES.indexOf(r);
    this.queue.sort((a, b) => rank(a.role) - rank(b.role) || a.seq - b.seq);
    if (this.blocked) return;
    for (const w of [...this.queue]) {
      if (this.running >= this.max()) break;
      if (this.playing && !INTERACTIVE.has(w.role)) continue;
      if (this.heldByGame(w.role)) continue;
      let l = this.loaded.get(w.role);
      // The role's model changed (another translator file): the old one goes once it is idle.
      if (l && l.spec.file !== w.spec.file) {
        if (l.busy || l.loading) continue;
        void this.release(w.role, "its model changed");
        l = undefined;
      }
      if (!l && !this.makeRoom(w.role, w.spec.ramMb)) continue;
      if (!l) l = this.startLoad(w.role, w.spec);
      this.queue.splice(this.queue.indexOf(w), 1);
      this.cancelIdle(l);
      l.busy++;
      this.running++;
      w.start();
    }
  }

  /**
   * Frees memory for a model: unloads idle models, the lowest role first, then the least recently used.
   *
   * @returns Whether it fits now.
   */
  private makeRoom(role: CpuRole, needMb: number): boolean {
    const budget = this.d.settings().ramBudgetMb;
    if (this.ramUsed() + needMb <= budget) return true;
    const idle = [...this.loaded].filter(([r, l]) => r !== role && !l.busy && !l.loading);
    // Only unload when that is enough; otherwise everything stays and the job waits.
    const freeable = idle.reduce((mb, [r, l]) => mb + this.memOf(r, l), 0);
    if (this.ramUsed() - freeable + needMb > budget) return false;
    idle.sort(([a, x], [b, y]) => CPU_ROLES.indexOf(b) - CPU_ROLES.indexOf(a) || x.lastUsed - y.lastUsed);
    for (const [r] of idle) {
      if (this.ramUsed() + needMb <= budget) break;
      void this.release(r, `memory for the ${role} model`);
    }
    return true;
  }

  /** Starts loading a role's model and records it as loaded (its memory counts from now). */
  private startLoad(role: CpuRole, spec: RoleSpec): Loaded {
    const threads = this.threadsFor(role);
    const at = (this.d.now ?? Date.now)();
    const l: Loaded = { spec, threads, loading: true, busy: 0, lastUsed: at, since: at, ready: Promise.resolve() };
    l.ready = this.d.engine.load(role, spec, threads).then(
      () => void (l.loading = false),
      (e: unknown) => {
        if (this.loaded.get(role) === l) this.loaded.delete(role);
        this.d.log?.(`CPU pool: the ${role} model did not load: ${e instanceof Error ? e.message : String(e)}`);
        throw e;
      },
    );
    this.loaded.set(role, l);
    return l;
  }

  private scheduleIdle(role: CpuRole, l: Loaded): void {
    this.cancelIdle(l);
    if (l.busy) return;
    const min = this.d.settings().idleMinutes[role];
    if (!(min > 0)) return;
    const set = this.d.setTimer ?? ((fn: () => void, ms: number) => {
      const h = setTimeout(fn, ms);
      h.unref?.();
      return h;
    });
    l.timer = set(() => {
      l.timer = undefined;
      if (this.loaded.get(role) === l && !l.busy) void this.release(role, `idle ${min} min`);
    }, min * 60_000);
  }

  private cancelIdle(l: Loaded): void {
    if (l.timer !== undefined) (this.d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(l.timer);
    l.timer = undefined;
  }

  /** Unloads a role's model (it must not be busy); the memory counts as free at once. */
  private async release(role: CpuRole, why: string): Promise<void> {
    const l = this.loaded.get(role);
    if (!l) return;
    this.cancelIdle(l);
    this.loaded.delete(role);
    this.d.log?.(`CPU pool: ${role} unloaded (${why}).`);
    await l.ready.catch(() => undefined);
    await this.d.engine.unload(role).catch(() => undefined);
    this.pump();
  }

  /**
   * A role's model now: `ready` (loaded, no job on it), `busy` (loaded, a job running), `unloaded` (not loaded, or
   * still loading).
   *
   * @param role - The role.
   */
  modelState(role: CpuRole): "ready" | "busy" | "unloaded" {
    const l = this.loaded.get(role);
    return !l || l.loading ? "unloaded" : l.busy ? "busy" : "ready";
  }

  /**
   * Loads a role's model ahead of its first job (the gate when it is turned on), through the queue like any job.
   *
   * @param role - The role.
   * @param signal - Aborts while it still waits.
   * @returns Once it is loaded; rejects when its model is not here or does not load.
   */
  async warm(role: CpuRole, signal?: AbortSignal): Promise<void> {
    if (this.modelState(role) !== "unloaded") return;
    await this.run(role, async () => undefined, signal);
  }

  /**
   * Unloads a role's model now when it is idle (Free memory, a setting changed).
   *
   * @param role - The role.
   * @returns Whether it was unloaded.
   */
  async unload(role: CpuRole): Promise<boolean> {
    const l = this.loaded.get(role);
    if (!l || l.busy) return false;
    await this.release(role, "asked");
    return true;
  }

  /** Unloads every idle model and refuses the waiting jobs (the app closes). */
  async stop(): Promise<void> {
    for (const w of this.queue.splice(0)) w.fail(new Error("The CPU models stopped."));
    await Promise.all([...this.loaded.keys()].map((r) => this.unload(r)));
  }

  /** @returns What the PC Health card shows. */
  status(): PoolStatus {
    const roles = CPU_ROLES.map((role): RoleStatus => {
      const l = this.loaded.get(role);
      const spec = l?.spec ?? this.known.get(role);
      const tps = this.tps.get(role);
      return {
        role,
        ...(spec ? { model: basename(spec.file.replace(/\\/g, "/")) } : {}),
        state: !l ? "unloaded" : l.loading ? "loading" : l.busy ? "running" : "loaded",
        ...(l ? { threads: l.threads, ramMb: Math.round(l.spec.ramMb), since: l.since } : {}),
        ...(l && !l.loading && this.d.rssMb?.(role) !== undefined ? { rssMb: Math.round(this.d.rssMb(role)!) } : {}),
        ...(tps !== undefined ? { tps } : {}),
        queued: this.queue.filter((w) => w.role === role).length,
      };
    });
    return { roles, running: this.running, maxGenerating: this.max(), ramUsedMb: Math.round(this.ramUsed()), ramBudgetMb: this.d.settings().ramBudgetMb, threadsBudget: this.threadsBudget, playing: this.playing, throttle: this.pressure, stopped: this.stopped, keep: [...this.keep] };
  }

  /**
   * Remembers which model a role would load, so the card can name it before its first job.
   *
   * @param role - The role.
   */
  async describe(role: CpuRole): Promise<void> {
    const spec = await Promise.resolve(this.d.spec(role)).catch(() => undefined);
    if (spec) this.known.set(role, spec);
    else this.known.delete(role);
  }
}
