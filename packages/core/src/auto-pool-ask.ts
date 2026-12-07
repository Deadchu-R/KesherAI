/**
 * Auto's classifier (auto-model.ts) on the CPU pool's small gate model (cpu-pool.ts), so it does not need a small
 * model of its own beside the main one. The pool is asked only when its gate copy is loaded and idle right now: Auto
 * has about 2 seconds per message, too short to load a model or to wait behind another job. Otherwise the next asker
 * (the small model beside the main one, then the main model) answers, and with none the words alone decide.
 */
import type { CpuRole } from "./cpu-pool.js";
import type { AskJson } from "./tool-router.js";

/** The short answer Auto's classifier needs (a need and a few words). */
const AUTO_MAX_TOKENS = 200;

/** What {@link poolAsk} reads from the CPU pool (server/build-cpu-pool.ts `CpuModels`). */
export interface PoolAskSource {
  /** Whether the pool is on (Settings). */
  enabled(): boolean;
  /** The role that holds the gate's model (`chat` when it shares that file), or undefined when there is none. */
  gateRole(): Promise<CpuRole | undefined>;
  /** A chat completion on a role's model through the pool's queue. */
  complete(role: CpuRole, messages: Array<{ role: "system" | "user"; content: string }>, o: { maxTokens?: number; temperature?: number; schema?: Record<string, unknown> }, signal?: AbortSignal): Promise<string>;
  pool: {
    /** Whether a role's model is loaded and idle. */
    modelState(role: CpuRole): "ready" | "busy" | "unloaded";
    /** The game mode and the pressure throttle (a held or paused pool is not asked). */
    status(): { stopped: boolean; keep: readonly CpuRole[]; throttle: string };
  };
}

/** Thrown when the pool cannot answer at once; {@link askWithFallback} then asks the next one. */
export class PoolNotReady extends Error {
  /** @param why - Why the pool cannot answer now (for the log). */
  constructor(why: string) {
    super(`The CPU pool's gate model is not ready: ${why}.`);
    this.name = "PoolNotReady";
  }
}

/**
 * A JSON call on the pool's gate model that answers only when that model is ready now (never loads it, never queues).
 *
 * @param cpu - The CPU pool and its models.
 * @returns An {@link AskJson} that throws {@link PoolNotReady} when the pool is off, held, busy or not loaded.
 */
export function poolAsk(cpu: PoolAskSource): AskJson {
  return async (system, user, schema, signal) => {
    if (!cpu.enabled()) throw new PoolNotReady("the pool is off");
    const role = await cpu.gateRole();
    if (!role) throw new PoolNotReady("no gate model on this computer");
    const st = cpu.pool.status();
    if ((st.stopped && !st.keep.includes(role)) || st.throttle === "pause") throw new PoolNotReady("held while a game or heavy program runs");
    const state = cpu.pool.modelState(role);
    if (state !== "ready") throw new PoolNotReady(state);
    return cpu.complete(role, [{ role: "system", content: system }, { role: "user", content: user }], { temperature: 0, maxTokens: AUTO_MAX_TOKENS, schema }, signal);
  };
}

/**
 * Asks `first`, and `then` when `first` was not ready ({@link PoolNotReady}). Any other failure (a timeout, a bad
 * answer) is passed on: the time budget is spent, so the caller falls back to the words.
 *
 * @param first - The preferred asker.
 * @param then - The next one, if any.
 * @returns One asker.
 */
export function askWithFallback(first: AskJson, then: AskJson | undefined): AskJson {
  if (!then) return first;
  return (system, user, schema, signal, opts) =>
    first(system, user, schema, signal, opts).catch((e: unknown) => {
      if (e instanceof PoolNotReady && !signal.aborted) return then(system, user, schema, signal, opts);
      throw e;
    });
}
