const HOUR = 3_600_000;
/** Readings further apart than this are not compared (the computer was off; other use of the account piles up). */
const MAX_GAP_MS = 2 * HOUR;
/** Two readings are of the same window when their reset times are this close. */
const SAME_RESET_MS = 5 * 60_000;
/** The least measured before a figure is given. Percents come rounded, so a tiny rise says little. */
export const QUOTA_COST_MIN = { agentHours: 1, fiveHourPct: 5, weekPct: 2 };
const KEEP_SAMPLES = 3000;
/**
 * The Claude runs in the task records (finished attempts, and the running ones up to now).
 *
 * @param tasks - The inbox's tasks.
 * @param now - ms.
 */
export function claudeRunsOf(tasks, now) {
    const out = [];
    for (const t of tasks) {
        for (const c of t.codingRuns ?? [])
            if (c.agent === "claude" && c.ms > 0)
                out.push({ startedAt: c.at - c.ms, endedAt: c.at });
        if ((t.runBy === "claude" || t.runBy === "opus") && t.startedAt) {
            const end = t.status === "running" ? now : t.endedAt;
            if (end && end > t.startedAt)
                out.push({ startedAt: t.startedAt, endedAt: end });
        }
    }
    return out;
}
/** Runs of the same start are one run (the longest end): a task's last attempt is in both of its records. */
function mergeRuns(runs) {
    const by = new Map();
    for (const r of runs)
        by.set(r.startedAt, Math.max(r.endedAt, by.get(r.startedAt) ?? 0));
    return [...by].map(([startedAt, endedAt]) => ({ startedAt, endedAt })).sort((a, b) => a.startedAt - b.startedAt);
}
/**
 * The history with a new reading and the runs seen now.
 *
 * @returns The new history, and whether it differs.
 */
export function addQuotaSample(h, quota, runs) {
    const last = h.samples.at(-1);
    const fresh = !!quota && (!last || quota.at > last.at);
    const samples = fresh ? [...h.samples, quota].slice(-KEEP_SAMPLES) : h.samples;
    const first = samples[0]?.at;
    // Runs that ended before the first reading can never be compared.
    const kept = first === undefined ? [] : mergeRuns([...h.runs, ...runs]).filter((r) => r.endedAt > first);
    const changed = fresh || JSON.stringify(kept) !== JSON.stringify(h.runs);
    return { history: { samples, runs: kept }, changed };
}
function measure(samples, runs, pick, needPct) {
    let agentMs = 0;
    let pct = 0;
    let prev;
    for (const q of samples) {
        const w = pick(q);
        if (!w)
            continue;
        const a = prev;
        prev = { at: q.at, w };
        // Across a reset (or a gap) the two percents say nothing about each other.
        if (!a || q.at <= a.at || q.at - a.at > MAX_GAP_MS || Math.abs(w.resetsAt - a.w.resetsAt) > SAME_RESET_MS || a.w.resetsAt <= q.at || w.usedPercentage < a.w.usedPercentage)
            continue;
        const ms = runs.reduce((s, r) => s + Math.max(0, Math.min(q.at, r.endedAt) - Math.max(a.at, r.startedAt)), 0);
        // With no agent running, the rise is someone else's use (the Claude app).
        if (ms <= 0)
            continue;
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
export function measureClaudeCost(h) {
    return {
        fiveHour: measure(h.samples, h.runs, (q) => q.fiveHour, QUOTA_COST_MIN.fiveHourPct),
        week: measure(h.samples, h.runs, (q) => q.sevenDay, QUOTA_COST_MIN.weekPct),
    };
}
