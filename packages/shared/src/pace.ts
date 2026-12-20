/**
 * Pace measurement: records how long task runs really took, learns real seconds per step and the
 * real ratio of final steps to the estimate, and answers "when will it be ready" with a range.
 */

/** One finished (or running) task run, as kept in the local history. */
export interface PaceRun {
  taskId: string;
  executor: string;
  model?: string;
  kind?: string;
  /** Start time (ms since epoch). */
  startedAt: number;
  /** Timestamp (ms) of each step, oldest first. */
  stepAt: number[];
  /** The estimate the task had at the start. */
  estSteps?: number;
  /** End time (ms); absent while it runs. */
  endedAt?: number;
  /** Final step count (set when it ends). */
  finalSteps?: number;
}

/** What was learned from history for one executor/model/kind. */
export interface PaceCalibration {
  /** Runs it is based on. */
  runs: number;
  /** Real seconds per step (median). */
  secPerStep: number;
  /** Real final steps divided by the estimate (median); 1 when unknown. */
  ratio: number;
  /** Spread of the ratio (relative, 0 = all runs alike). */
  spread: number;
}

/** The answer for one task. */
export interface PaceEta {
  /** Steps done. */
  steps: number;
  /** Recent pace in steps per minute (0 when unknown). */
  pace: number;
  /** The corrected estimate of the final step count. */
  estSteps: number;
  /** Expected end (ms since epoch). */
  eta: number;
  /** Earliest and latest likely end (ms). */
  etaRange: [number, number];
  /** How much to trust it. */
  confidence: "low" | "medium" | "high";
}

const KEEP_RUNS = 200;
const RECENT_STEPS = 6;
const DEFAULT_SEC_PER_STEP = 45;

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Adds a run to the history (replacing the same task id), keeping the newest ones.
 *
 * @param history - The history so far.
 * @param run - The run.
 * @returns The new history.
 */
export function recordRun(history: readonly PaceRun[], run: PaceRun): PaceRun[] {
  return [...history.filter((r) => r.taskId !== run.taskId), run].slice(-KEEP_RUNS);
}

/**
 * Learns the real seconds per step and the real ratio of final steps to the estimate from finished runs,
 * matching executor, model and kind (most specific first, then fewer fields).
 *
 * @param history - The runs.
 * @param key - Which runs count.
 * @returns The calibration, or undefined with no finished run.
 */
export function calibrate(history: readonly PaceRun[], key: { executor: string; model?: string; kind?: string }): PaceCalibration | undefined {
  const done = history.filter((r) => r.endedAt && r.finalSteps && r.finalSteps > 0 && r.endedAt > r.startedAt);
  const tiers = [
    (r: PaceRun) => r.executor === key.executor && r.model === key.model && r.kind === key.kind,
    (r: PaceRun) => r.executor === key.executor && r.kind === key.kind,
    (r: PaceRun) => r.executor === key.executor,
  ];
  for (const match of tiers) {
    const runs = done.filter(match);
    if (!runs.length) continue;
    const secs = runs.map((r) => (r.endedAt! - r.startedAt) / 1000 / r.finalSteps!);
    const ratios = runs.filter((r) => r.estSteps && r.estSteps > 0).map((r) => r.finalSteps! / r.estSteps!);
    const ratio = ratios.length ? median(ratios) : 1;
    const spread = ratios.length > 1 && ratio > 0 ? median(ratios.map((x) => Math.abs(x - ratio))) / ratio : ratios.length ? 0.3 : 0.5;
    return { runs: runs.length, secPerStep: median(secs), ratio, spread };
  }
  return undefined;
}

/**
 * Recent pace in steps per minute, from the last step timestamps (or the whole run when it has few steps).
 *
 * @param run - The running run.
 * @param now - Now (ms).
 * @returns Steps per minute, 0 when there is nothing to measure.
 */
export function recentPace(run: PaceRun, now: number): number {
  const at = run.stepAt;
  if (!at.length) return 0;
  const from = at.length > RECENT_STEPS ? at[at.length - RECENT_STEPS]! : run.startedAt;
  const n = at.length > RECENT_STEPS ? RECENT_STEPS : at.length;
  const span = Math.max(1000, Math.max(at[at.length - 1]!, now) - from);
  return Math.round((n / (span / 60000)) * 100) / 100;
}

/**
 * ETA for a running task: corrected step estimate times the learned (or measured) seconds per step, with a range.
 *
 * @param run - The running run.
 * @param history - Finished runs to learn from.
 * @param now - Now (ms).
 * @returns The answer.
 */
export function estimateEta(run: PaceRun, history: readonly PaceRun[], now: number): PaceEta {
  const cal = calibrate(history, run);
  const steps = run.stepAt.length;
  const pace = recentPace(run, now);
  const raw = run.estSteps && run.estSteps > 0 ? run.estSteps : 20;
  const corrected = Math.max(steps + 1, Math.round(raw * (cal?.ratio ?? 1)));
  const secStep = pace > 0 ? 60 / pace : cal?.secPerStep ?? DEFAULT_SEC_PER_STEP;
  const blended = pace > 0 && cal ? (secStep + cal.secPerStep) / 2 : secStep;
  const left = Math.max(1, corrected - steps);
  const spread = Math.min(0.9, Math.max(0.15, (cal?.spread ?? 0.5) + (steps < 5 ? 0.2 : 0)));
  const eta = now + left * blended * 1000;
  const lo = now + left * (1 - spread) * blended * 1000;
  const hi = now + left * (1 + spread * 1.5) * blended * 1000;
  const confidence = !cal || cal.runs < 3 ? "low" : spread <= 0.3 && steps >= 5 ? "high" : "medium";
  return { steps, pace, estSteps: corrected, eta: Math.round(eta), etaRange: [Math.round(lo), Math.round(hi)], confidence };
}

/**
 * ETA for a queued task: the running tasks' remaining time spread over `slots` workers, plus the tasks ahead of it.
 *
 * @param queuePos - Place in the queue (1 = next).
 * @param runningLeftMs - Remaining time of each running task (ms).
 * @param avgRunMs - Typical full run length (ms).
 * @param now - Now (ms).
 * @returns Expected start and end, as ms since epoch.
 */
export function estimateQueued(queuePos: number, runningLeftMs: readonly number[], avgRunMs: number, now: number): { start: number; eta: number } {
  const slots = Math.max(1, runningLeftMs.length);
  const firstFree = runningLeftMs.length ? Math.min(...runningLeftMs) : 0;
  const waves = Math.floor((Math.max(1, queuePos) - 1) / slots);
  const start = now + firstFree + waves * avgRunMs;
  return { start: Math.round(start), eta: Math.round(start + avgRunMs) };
}

/**
 * A range as "16:50–17:20" (24-hour, local time).
 *
 * @param range - Start and end (ms).
 * @returns The text.
 */
export function etaRangeText(range: readonly [number, number]): string {
  const f = (ms: number) => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const a = f(range[0]);
  const b = f(range[1]);
  return a === b ? a : `${a}–${b}`;
}
