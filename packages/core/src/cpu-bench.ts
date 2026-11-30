/**
 * The benchmark of the small CPU models together (WORK_LIST "benchmark the three together on the 9950X3D"): the chat
 * gate (conductor), the translator and the task-watch model (the dispatcher / run watchdog), each alone and then all
 * three at once while the main GPU model writes an answer. It reports tokens a second for each, how much the GPU model
 * slows down beside them, and the memory the three take (the computer's free memory before, and its lowest point
 * during the run, sampled every half second).
 *
 * Plain logic with injected calls (tests pass fakes); server/build-cpu-bench.ts wires it to the pool and the engine.
 * Nothing the models write is kept: only counts and times.
 */

/** One measured answer. */
export interface BenchCall {
  /** Tokens the model wrote. */
  tokens: number;
  /** Wall time in ms (load included the first time). */
  ms: number;
  /** The engine's own writing speed (llama.cpp `timings.predicted_per_second`), when it gave one. */
  perSecond?: number;
}

/** What the benchmark needs. */
export interface BenchDeps {
  /** The CPU roles to measure, with the name shown (e.g. `gate` "Conductor"). Roles that share a copy are listed once. */
  roles: Array<{ role: string; label: string }>;
  /** One answer on a CPU role through the pool's queue. */
  cpu: (role: string, prompt: string, maxTokens: number, signal: AbortSignal) => Promise<BenchCall>;
  /** One answer on the main GPU model, or undefined when no model is loaded there. */
  gpu?: (prompt: string, maxTokens: number, signal: AbortSignal) => Promise<BenchCall>;
  /** The computer's free memory now, in MB. */
  freeMb: () => number;
  /** The pool's own count of the memory its loaded models take, MB (counts models loaded before the run too). */
  poolMb?: () => number;
  /** Whether a game or heavy app holds the CPU models now (the benchmark then does not start). */
  held?: () => boolean;
  /** Waits (tests pass a fake that returns at once). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** One role's result. */
export interface BenchRole {
  role: string;
  label: string;
  /** First answer (loads the model when it was not loaded): ms. */
  firstMs?: number;
  /** Tokens a second alone, and with the others and the GPU model at once. */
  alone?: number;
  together?: number;
  /** The error, when this role could not answer. */
  error?: string;
}

/** The whole result. */
export interface BenchResult {
  at: number;
  roles: BenchRole[];
  /** The main GPU model: tokens a second alone and while the three CPU models write. Absent when none is loaded. */
  gpu?: { alone?: number; together?: number; error?: string };
  /** Free memory before the run, its lowest point, and the difference (what the models took). */
  ram: { freeBeforeMb: number; freeLowestMb: number; usedMb: number; poolMb?: number };
  /** How long the whole run took, ms. */
  ms: number;
}

/** The text each model writes: long enough for a steady speed, the same every run. */
export const BENCH_PROMPT = "Write a short paragraph (about 120 words) explaining why small models on the processor help a home AI app.";
/** Tokens per answer (enough for a steady speed, short enough to finish in seconds on a 2B). */
export const BENCH_TOKENS = 128;
/** The whole run's limit. */
export const BENCH_LIMIT_MS = 5 * 60_000;

/** Tokens a second for one answer: the engine's own figure when it gave one, else tokens over wall time. */
export function speedOf(c: BenchCall): number {
  const v = c.perSecond && c.perSecond > 0 ? c.perSecond : c.ms > 0 ? (c.tokens * 1000) / c.ms : 0;
  return Math.round(v * 10) / 10;
}

/**
 * Runs the benchmark: a first answer on each role (loads it), each role alone, then all at once with the GPU model.
 *
 * @param d - The calls (see {@link BenchDeps}).
 * @param signal - Stops the run (also stopped after {@link BENCH_LIMIT_MS}).
 * @returns The result; a role that failed carries its error and the rest still run.
 */
export async function runCpuBench(d: BenchDeps, signal?: AbortSignal): Promise<BenchResult> {
  if (d.held?.()) throw new Error("A game or heavy app holds the CPU models now. Run the benchmark after it closes.");
  if (!d.roles.length) throw new Error("No small CPU model is set up on this computer.");
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = now();
  const stop = AbortSignal.any([AbortSignal.timeout(BENCH_LIMIT_MS), ...(signal ? [signal] : [])]);
  const freeBeforeMb = d.freeMb();
  let lowest = freeBeforeMb;
  const sample = () => void (lowest = Math.min(lowest, d.freeMb()));
  const roles: BenchRole[] = d.roles.map((r) => ({ role: r.role, label: r.label }));
  const fail = (r: BenchRole, e: unknown) => void (r.error = (e instanceof Error ? e.message : String(e)).slice(0, 160));

  // 1. A first answer on each (loads the model), one after another so the load times are each its own.
  for (const r of roles) {
    const t = now();
    await d.cpu(r.role, BENCH_PROMPT, 8, stop).then(() => void (r.firstMs = now() - t), (e) => fail(r, e));
    sample();
  }
  // 2. Each alone.
  for (const r of roles.filter((x) => !x.error)) {
    await d.cpu(r.role, BENCH_PROMPT, BENCH_TOKENS, stop).then((c) => void (r.alone = speedOf(c)), (e) => fail(r, e));
    sample();
  }
  let gpu: BenchResult["gpu"];
  if (d.gpu) {
    gpu = {};
    await d.gpu(BENCH_PROMPT, BENCH_TOKENS, stop).then((c) => void (gpu!.alone = speedOf(c)), (e) => void (gpu!.error = String((e as Error)?.message ?? e).slice(0, 160)));
  }
  // 3. All at once, with the GPU model writing too; free memory sampled meanwhile.
  let running = true;
  const sampler = (async () => {
    while (running && !stop.aborted) {
      sample();
      await sleep(500);
    }
  })();
  const jobs: Array<Promise<unknown>> = roles.filter((x) => !x.error).map((r) => d.cpu(r.role, BENCH_PROMPT, BENCH_TOKENS, stop).then((c) => void (r.together = speedOf(c)), (e) => fail(r, e)));
  if (d.gpu && gpu && !gpu.error) jobs.push(d.gpu(BENCH_PROMPT, BENCH_TOKENS, stop).then((c) => void (gpu!.together = speedOf(c)), (e) => void (gpu!.error = String((e as Error)?.message ?? e).slice(0, 160))));
  await Promise.all(jobs);
  running = false;
  await sampler;
  sample();
  const poolMb = d.poolMb?.();
  return { at: start, roles, ...(gpu ? { gpu } : {}), ram: { freeBeforeMb, freeLowestMb: lowest, usedMb: Math.max(0, freeBeforeMb - lowest), ...(poolMb !== undefined ? { poolMb } : {}) }, ms: now() - start };
}
