/**
 * The measured Claude quota cost of one agent-hour: quota readings over time against the agent-hours of the Claude tasks
 * that ran between them. Nothing is invented: until enough was measured there is no figure, only how far it got.
 */
import type { ClaudeQuota, ClaudeWindow } from "./claude-code.js";

const HOUR = 3_600_000;
/** Readings further apart than this are not compared (the computer was off; other use of the account piles up). */
const MAX_GAP_MS = 2 * HOUR;
/** Two readings are of the same window when their reset times are this close. */
const SAME_RESET_MS = 5 * 60_000;
/** The least measured before a figure is given. Percents come rounded, so a tiny rise says little. */
export const QUOTA_COST_MIN = { agentHours: 1, fiveHourPct: 5, weekPct: 2 } as const;
const KEEP_SAMPLES = 3000;

/** One run of a Claude task (still running: up to when it was last seen). */
export interface AgentRun {
  startedAt: number;
  endedAt: number;
}

/** What is kept on disk. */
export interface QuotaHistory {
  samples: ClaudeQuota[];
  runs: AgentRun[];
}

/** One window's measurement. */
export interface WindowMeasure {
  /** Absent: still measuring. */
  pctPerAgentHour?: number;
  /** Agent-hours and quota percent counted so far. */
  agentHours: number;
  pct: number;
  /** The percent needed for a figure (with {@link QUOTA_COST_MIN} agent-hours). */
  needPct: number;
}

/** Both windows. */
export interface ClaudeCostMeasure {
  fiveHour: WindowMeasure;
  week: WindowMeasure;
}

/** The part of a task record this reads. */
export interface RunRecord {
  runBy?: string;
  status?: string;
  startedAt?: number;
  endedAt?: number;
  /** Finished attempts; `at` is when each ended. */
  codingRuns?: ReadonlyArray<{ agent: string; at: number; ms: number }>;
}

/**
 * The Claude runs in the task records (finished attempts, and the running ones up to now).
 *
 * @param tasks - The inbox's tasks.
 * @param now - ms.
 */
export function claudeRunsOf(tasks: readonly RunRecord[], now: number): AgentRun[] {
  const out: AgentRun[] = [];
  for (const t of tasks) {
    for (const c of t.codingRuns ?? []) if (c.agent === "claude" && c.ms > 0) out.push({ startedAt: c.at - c.ms, endedAt: c.at });
    if ((t.runBy === "claude" || t.runBy === "opus") && t.startedAt) {
      const end = t.status === "running" ? now : t.endedAt;
      if (end && end > t.startedAt) out.push({ startedAt: t.startedAt, endedAt: end });
    }
  }
  return out;
}

/** Runs of the same start are one run (the longest end): a task's last attempt is in both of its records. */
function mergeRuns(runs: readonly AgentRun[]): AgentRun[] {
  const by = new Map<number, number>();
  for (const r of runs) by.set(r.startedAt, Math.max(r.endedAt, by.get(r.startedAt) ?? 0));
  return [...by].map(([startedAt, endedAt]) => ({ startedAt, endedAt })).sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * The history with a new reading and the runs seen now.
 *
 * @returns The new history, and whether it differs.
 */
export function addQuotaSample(h: QuotaHistory, quota: ClaudeQuota | undefined, runs: readonly AgentRun[]): { history: QuotaHistory; changed: boolean } {
  const last = h.samples.at(-1);
  const fresh = !!quota && (!last || quota.at > last.at);
  const samples = fresh ? [...h.samples, quota].slice(-KEEP_SAMPLES) : h.samples;
  const first = samples[0]?.at;
  // Runs that ended before the first reading can never be compared.
  const kept = first === undefined ? [] : mergeRuns([...h.runs, ...runs]).filter((r) => r.endedAt > first);
  const changed = fresh || JSON.stringify(kept) !== JSON.stringify(h.runs);
  return { history: { samples, runs: kept }, changed };
}

function measure(samples: readonly ClaudeQuota[], runs: readonly AgentRun[], pick: (q: ClaudeQuota) => ClaudeWindow | undefined, needPct: number): WindowMeasure {
  let agentMs = 0;
  let pct = 0;
  let prev: { at: number; w: ClaudeWindow } | undefined;
  for (const q of samples) {
    const w = pick(q);
    if (!w) continue;
    const a = prev;
    prev = { at: q.at, w };
    // Across a reset (or a gap) the two percents say nothing about each other.
    if (!a || q.at <= a.at || q.at - a.at > MAX_GAP_MS || Math.abs(w.resetsAt - a.w.resetsAt) > SAME_RESET_MS || a.w.resetsAt <= q.at || w.usedPercentage < a.w.usedPercentage) continue;
    const ms = runs.reduce((s, r) => s + Math.max(0, Math.min(q.at, r.endedAt) - Math.max(a.at, r.startedAt)), 0);
    // With no agent running, the rise is someone else's use (the Claude app).
    if (ms <= 0) continue;
    agentMs += ms;
    pct += w.usedPercentage - a.w.usedPercentage;
  }
  const agentHours = agentMs / HOUR;
  const enough = agentHours >= QUOTA_COST_MIN.agentHours && pct >= needPct;
  return { ...(enough ? { pctPerAgentHour: pct / agentHours } : {}), agentHours, pct, needPct };
}

/**
 * Percent of each window per agent-hour, from the history.
 *
 * @param h - Readings and runs.
 */
export function measureClaudeCost(h: QuotaHistory): ClaudeCostMeasure {
  return {
    fiveHour: measure(h.samples, h.runs, (q) => q.fiveHour, QUOTA_COST_MIN.fiveHourPct),
    week: measure(h.samples, h.runs, (q) => q.sevenDay, QUOTA_COST_MIN.weekPct),
  };
}
