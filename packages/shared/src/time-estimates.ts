/**
 * Time estimates in minutes (Roee, 22.12: "estSteps are far off"): from measured run durations, not from step counts.
 * Pure functions; the PC feeds them its finished tasks and build times.
 */

/** One finished run, as measured. */
export interface RunSample {
  /** Provider (the task's `runBy`), model and kind (design, code, research, task). */
  provider: string;
  model?: string;
  kind: string;
  /** How long it ran (ms). */
  ms: number;
  /** Tool steps it took, when known: lets a big task be told from a small one. */
  steps?: number;
}

/** A run shorter than this, or with fewer steps than {@link REAL_RUN_STEPS}, did no real work (marked as built, moved away). */
export const REAL_RUN_MS = 60_000;
export const REAL_RUN_STEPS = 3;

/** Whether a finished run says anything about how long work takes. */
export const isRealRun = (s: Pick<RunSample, "ms" | "steps">): boolean => s.ms >= REAL_RUN_MS && (s.steps === undefined || s.steps >= REAL_RUN_STEPS);

/** A task as the estimate needs it. */
export interface EstimateTask {
  id: string;
  provider: string;
  model?: string;
  kind: string;
  /** Running now, with the start time (ms). */
  startedAt?: number;
  running: boolean;
  /** Place in the line while it waits (1 = next). */
  queuePos?: number;
  /** Steps taken and the step estimate: the fallback when there is no history at all. */
  steps?: number;
  estSteps?: number;
}

/** What is guessed when nothing was measured yet (ms per estimated step). */
export const FALLBACK_MS_PER_STEP = 20_000;
const MIN_MS = 60_000;

/** The middle value of a list (0 for none). */
export function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The basis of an estimate: how specific the history it came from was. */
export type EstimateBasis = "model" | "provider" | "kind" | "all" | "steps";

/**
 * How long a run of this kind takes (ms): the median of the same provider+model+kind, else provider+kind, else kind,
 * else every run, else the step guess. `correction` (from {@link accuracyFactor}) scales it.
 */
export function runMs(t: Pick<EstimateTask, "provider" | "model" | "kind" | "estSteps">, history: readonly RunSample[], correction = 1): { ms: number; basis: EstimateBasis } {
  const tiers: Array<[EstimateBasis, (s: RunSample) => boolean]> = [
    ["model", (s) => s.provider === t.provider && !!t.model && s.model === t.model && s.kind === t.kind],
    ["provider", (s) => s.provider === t.provider && s.kind === t.kind],
    ["kind", (s) => s.kind === t.kind],
    ["all", () => true],
  ];
  for (const [basis, pick] of tiers) {
    const got = history.filter((s) => pick(s) && s.ms > 0);
    if (got.length >= (basis === "all" ? 1 : 2) || (got.length === 1 && basis === "model")) {
      // With a step estimate and enough measured steps, the size counts: time per step times this task's steps.
      const perStep = t.estSteps ? got.filter((s) => s.steps).map((s) => s.ms / s.steps!) : [];
      const ms = perStep.length >= 2 ? median(perStep) * t.estSteps! : median(got.map((s) => s.ms));
      return { ms: Math.max(MIN_MS, ms * correction), basis };
    }
  }
  return { ms: Math.max(MIN_MS, (t.estSteps ?? 10) * FALLBACK_MS_PER_STEP * correction), basis: "steps" };
}

/** One task's estimate. */
export interface TaskEstimate {
  id: string;
  /** Minutes until it is done: the wait for its turn plus its own run (running: what is left). */
  estMinutes: number;
  /** When it should be done (ms since epoch). */
  etaAt: number;
  basis: EstimateBasis;
}

/**
 * Estimates every open task. Each provider works one task at a time: a running task counts what is left of its run, then
 * the waiting ones follow in line order. `lanes` = how many tasks a provider runs at once (default 1), for all or per provider.
 */
export function estimateTasks(open: readonly EstimateTask[], history: readonly RunSample[], now: number, correction = 1, lanes: number | ((provider: string) => number) = 1): TaskEstimate[] {
  const out: TaskEstimate[] = [];
  const byProvider = new Map<string, EstimateTask[]>();
  for (const t of open) byProvider.set(t.provider, [...(byProvider.get(t.provider) ?? []), t]);
  for (const [provider, list] of byProvider) {
    const width = typeof lanes === "number" ? lanes : lanes(provider);
    const free: number[] = Array.from({ length: Math.max(1, width) }, () => now);
    const running = list.filter((t) => t.running);
    const waiting = list.filter((t) => !t.running).sort((a, b) => (a.queuePos ?? 1e9) - (b.queuePos ?? 1e9));
    for (const t of [...running, ...waiting]) {
      const { ms, basis } = runMs(t, history, correction);
      const left = t.running && t.startedAt ? Math.max(MIN_MS / 2, ms - (now - t.startedAt)) : ms;
      free.sort((a, b) => a - b);
      const start = t.running ? now : free[0]!;
      const end = start + left;
      free[0] = end;
      out.push({ id: t.id, estMinutes: Math.max(1, Math.round((end - now) / 60_000)), etaAt: end, basis });
    }
  }
  return out;
}

/** An estimate against what happened, kept to self-correct. */
export interface AccuracyRecord {
  estMs: number;
  actualMs: number;
}

/**
 * The factor the next estimates are scaled by: the median of actual / estimated over the recent records, kept between
 * 0.5 and 2 so one odd run cannot swing it. 1 when there are fewer than 3 records.
 */
export function accuracyFactor(records: readonly AccuracyRecord[]): number {
  const r = records.filter((x) => x.estMs > 0 && x.actualMs > 0).slice(-30).map((x) => x.actualMs / x.estMs);
  return r.length < 3 ? 1 : Math.min(2, Math.max(0.5, median(r)));
}

/** A build's estimate (from past build durations): minutes left and the ready-at time. */
export interface BuildEstimate {
  estMinutes: number;
  readyAt: number;
  /** How many past builds it comes from (0 = the default guess). */
  samples: number;
}

/** What a build takes when none was measured yet (ms). */
export const DEFAULT_BUILD_MS = 12 * 60_000;

/** When a build that started at `startedAt` is ready, from past build durations (ms). */
export function estimateBuild(startedAt: number, pastMs: readonly number[], now: number): BuildEstimate {
  const good = pastMs.filter((x) => x > 0).slice(-20);
  const total = good.length ? median(good) : DEFAULT_BUILD_MS;
  const readyAt = Math.max(now + 60_000, startedAt + total);
  return { estMinutes: Math.max(1, Math.round((readyAt - now) / 60_000)), readyAt, samples: good.length };
}

/** A WORK_LIST category's remaining time. */
export interface CategoryEstimate {
  category: string;
  open: number;
  estMinutes: number;
  etaAt: number;
}

/**
 * Remaining time per category: the sum of its open tasks' own run times (not their waiting) divided by the pace, i.e.
 * how many providers work at once (`parallel`, at least 1). `own` gives each open task's category and run minutes.
 */
export function estimateCategories(own: ReadonlyArray<{ category: string; runMinutes: number }>, now: number, parallel = 1): CategoryEstimate[] {
  const by = new Map<string, { open: number; min: number }>();
  for (const o of own) {
    const c = by.get(o.category) ?? { open: 0, min: 0 };
    c.open++;
    c.min += Number.isFinite(o.runMinutes) ? o.runMinutes : 0;
    by.set(o.category, c);
  }
  return [...by.entries()].map(([category, c]) => {
    const estMinutes = Math.max(1, Math.round(c.min / Math.max(1, Number.isFinite(parallel) ? parallel : 1)));
    return { category, open: c.open, estMinutes, etaAt: now + estMinutes * 60_000 };
  });
}

/** "~12 min" / "~1 h 5 min" (English; the web has its own Hebrew text). */
export function minutesText(m: number): string {
  return m < 60 ? `~${m} min` : `~${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
