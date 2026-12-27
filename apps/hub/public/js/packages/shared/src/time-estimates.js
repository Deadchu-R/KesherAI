/**
 * Time estimates in minutes (Roee, 22.12: "estSteps are far off"): from measured run durations, not from step counts.
 * Pure functions; the PC feeds them its finished tasks and build times.
 */
/** A run shorter than this, or with fewer steps than {@link REAL_RUN_STEPS}, did no real work (marked as built, moved away). */
export const REAL_RUN_MS = 60_000;
export const REAL_RUN_STEPS = 3;
/** Whether a finished run says anything about how long work takes. */
export const isRealRun = (s) => s.ms >= REAL_RUN_MS && (s.steps === undefined || s.steps >= REAL_RUN_STEPS);
/** What is guessed when nothing was measured yet (ms per estimated step). */
export const FALLBACK_MS_PER_STEP = 20_000;
const MIN_MS = 60_000;
/** The middle value of a list (0 for none). */
export function median(xs) {
    if (!xs.length)
        return 0;
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
/**
 * How long a run of this kind takes (ms): the median of the same provider+model+kind, else provider+kind, else kind,
 * else every run, else the step guess. `correction` (from {@link accuracyFactor}) scales it.
 */
export function runMs(t, history, correction = 1) {
    const { ms, basis } = runRange(t, history, correction);
    return { ms, basis };
}
/** With fewer runs than this in the group, its own spread is not trusted and {@link DEFAULT_HIGH_RATIO} is used. */
export const MIN_SPREAD_RUNS = 4;
/** With no measured spread, the 90% time is this many times the likely time (an assumption). */
export const DEFAULT_HIGH_RATIO = 2;
/** A run counts at most this many times the median when the spread is measured (a hung run must not stretch it). */
const SPREAD_CAP = 5;
/** The 0..1 quantile of a list (nearest rank, 0 for none). */
function quantile(xs, q) {
    if (!xs.length)
        return 0;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))];
}
/** Mean relative error of a list of [predicted, actual]. */
const relError = (pairs) => median(pairs.map(([p, a]) => Math.abs(p - a) / a));
/**
 * Whether time per step predicts the runs of a group better than their plain median, measured on the history itself:
 * each run is predicted from the others (leave one out) both ways and the median relative errors are compared.
 */
export function stepsPredictBetter(got) {
    const withSteps = got.filter((s) => s.steps);
    if (withSteps.length < 2)
        return false;
    const viaSteps = [];
    const viaMedian = [];
    for (const s of withSteps) {
        const rest = got.filter((o) => o !== s);
        viaSteps.push([median(withSteps.filter((o) => o !== s).map((o) => o.ms / o.steps)) * s.steps, s.ms]);
        viaMedian.push([median(rest.map((o) => o.ms)), s.ms]);
    }
    return relError(viaSteps) < relError(viaMedian);
}
/**
 * Like {@link runMs}, with the 90% time too: `ms90` is the likely time times the group's own spread (the 90th percentile of
 * its runs over their median), or {@link DEFAULT_HIGH_RATIO} when the group has fewer than {@link MIN_SPREAD_RUNS} runs.
 * Step estimates are used only when {@link stepsPredictBetter}.
 */
export function runRange(t, history, correction = 1) {
    const tiers = [
        ["model", (s) => s.provider === t.provider && !!t.model && s.model === t.model && s.kind === t.kind],
        ["provider", (s) => s.provider === t.provider && s.kind === t.kind],
        ["kind", (s) => s.kind === t.kind],
        ["all", () => true],
    ];
    for (const [basis, pick] of tiers) {
        const got = history.filter((s) => pick(s) && s.ms > 0);
        if (got.length >= (basis === "all" ? 1 : 2) || (got.length === 1 && basis === "model")) {
            // With a step estimate and steps that predict well, the size counts: time per step times this task's steps.
            const useSteps = !!t.estSteps && stepsPredictBetter(got);
            const mid = median(got.map((s) => s.ms));
            const ms = useSteps ? median(got.filter((s) => s.steps).map((s) => s.ms / s.steps)) * t.estSteps : mid;
            const ratio = got.length >= MIN_SPREAD_RUNS && mid > 0 ? Math.max(1, quantile(got.map((s) => Math.min(s.ms / mid, SPREAD_CAP)), 0.9)) : DEFAULT_HIGH_RATIO;
            const likely = Math.max(MIN_MS, ms * correction);
            return { ms: likely, ms90: likely * ratio, basis };
        }
    }
    const guess = Math.max(MIN_MS, (t.estSteps ?? 10) * FALLBACK_MS_PER_STEP * correction);
    return { ms: guess, ms90: guess * DEFAULT_HIGH_RATIO, basis: "steps" };
}
/**
 * Estimates every open task. Each provider works one task at a time: a running task counts what is left of its run, then
 * the waiting ones follow in line order. `lanes` = how many tasks a provider runs at once (default 1), for all or per provider.
 */
export function estimateTasks(open, history, now, correction = 1, lanes = 1) {
    const out = [];
    const byProvider = new Map();
    for (const t of open)
        byProvider.set(t.provider, [...(byProvider.get(t.provider) ?? []), t]);
    for (const [provider, list] of byProvider) {
        const width = typeof lanes === "number" ? lanes : lanes(provider);
        const free = Array.from({ length: Math.max(1, width) }, () => now);
        const running = list.filter((t) => t.running);
        const waiting = list.filter((t) => !t.running).sort((a, b) => (a.queuePos ?? 1e9) - (b.queuePos ?? 1e9));
        for (const t of [...running, ...waiting]) {
            const { ms, ms90, basis } = runRange(t, history, typeof correction === "number" ? correction : correction(t));
            const elapsed = t.running && t.startedAt ? now - t.startedAt : 0;
            const left = t.running && t.startedAt ? Math.max(MIN_MS / 2, ms - elapsed) : ms;
            const left90 = Math.max(left, t.running && t.startedAt ? ms90 - elapsed : ms90);
            free.sort((a, b) => a - b);
            const start = t.running ? now : free[0];
            const end = start + left;
            free[0] = end;
            out.push({ id: t.id, estMinutes: Math.max(1, Math.round((end - now) / 60_000)), etaAt: end, basis, estMinutes90: Math.max(1, Math.round((start + left90 - now) / 60_000)) });
        }
    }
    return out;
}
/**
 * Limits of a correction. 0.5-2 was too tight: with a real bias of x3 or more the cap hid how far off the estimates were.
 * 0.2 (a fifth) and 8 allow a large, real bias, and still stop one odd run (the group's median is used, not one run).
 */
export const MIN_FACTOR = 0.2;
export const MAX_FACTOR = 8;
/** Records are weighed half as much for every this many newer records in their list (recent runs count more). */
export const RECENT_HALF_LIFE = 10;
/** A group is pulled toward its wider group as if the wider group's factor were this many extra runs of its own. */
export const PRIOR_RUNS = 4;
/** Most records read per group. */
const MAX_RECORDS = 60;
/** The least records the widest group needs before it corrects at all. */
const MIN_RECORDS = 3;
/** The weighted quantile of values (recent last in `vals`: weight halves every {@link RECENT_HALF_LIFE} records). */
function recentQuantile(vals, q) {
    const n = vals.length;
    const rows = vals.map((v, i) => ({ v, w: 0.5 ** ((n - 1 - i) / RECENT_HALF_LIFE) })).sort((a, b) => a.v - b.v);
    const half = rows.reduce((a, r) => a + r.w, 0) * q;
    let acc = 0;
    for (const r of rows) {
        acc += r.w;
        if (acc >= half)
            return r.v;
    }
    return rows[rows.length - 1].v;
}
const clampFactor = (x) => Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, x));
/**
 * The factor the next estimates are scaled by, learned per group: provider + kind + size, each narrower group pulled
 * toward the wider one (provider + kind, then provider, then all) as `(n * own + PRIOR_RUNS * wider) / (n + PRIOR_RUNS)`
 * in log space, n = its runs. Each group's own value is the recency-weighted median of actual / estimated, so a group with
 * few runs follows the wider group. Fields missing from `group` are skipped. Kept between {@link MIN_FACTOR} and
 * {@link MAX_FACTOR}. 1 when there are fewer than 3 records overall.
 */
export function accuracyFactor(records, group = {}) {
    const good = records.filter((x) => x.estMs > 0 && x.actualMs > 0);
    const all = good.slice(-MAX_RECORDS).map((x) => Math.log(x.actualMs / x.estMs));
    let f = all.length < MIN_RECORDS ? 0 : Math.log(clampFactor(Math.exp(recentQuantile(all, 0.5))));
    const keys = ["provider", "kind", "size"].filter((k) => group[k] !== undefined);
    for (let n = 1; n <= keys.length; n++) {
        const use = keys.slice(0, n);
        const own = good.filter((x) => use.every((k) => x[k] === group[k])).slice(-MAX_RECORDS).map((x) => Math.log(x.actualMs / x.estMs));
        if (!own.length)
            continue;
        const mine = Math.log(clampFactor(Math.exp(recentQuantile(own, 0.5))));
        f = (own.length * mine + PRIOR_RUNS * f) / (own.length + PRIOR_RUNS);
    }
    // Rounded so that a group of equal ratios gives exactly that ratio (not 1.5000000000000002).
    return Math.round(clampFactor(Math.exp(f)) * 1e6) / 1e6;
}
/** Runs needed before the first one is estimated in {@link replayAccuracy} (earlier ones have no history to go on). */
const REPLAY_WARMUP = 4;
/**
 * Replays a history in order, each run estimated only from the runs before it, the old way (one factor for all, 0.5-2,
 * last 30, steps always when there are any) and the new way (per group, {@link accuracyFactor}, steps only when they
 * predict better). Returns the median relative error `|estimate - actual| / actual` of each, for a before/after number.
 * Real runs only ({@link isRealRun}); the first runs are history only.
 */
export function replayAccuracy(history) {
    const real = history.filter((r) => isRealRun(r));
    const oldRecords = [];
    const newRecords = [];
    const oldErr = [];
    const newErr = [];
    for (let i = 0; i < real.length; i++) {
        const run = real[i];
        const before = real.slice(0, i);
        if (i >= REPLAY_WARMUP) {
            const oldFactor = Math.min(2, Math.max(0.5, oldMedian(oldRecords)));
            oldErr.push(Math.abs(legacyMs(run, before) * oldFactor - run.ms) / run.ms);
            const factor = accuracyFactor(newRecords, { provider: run.provider, kind: run.kind, ...(run.size ? { size: run.size } : {}) });
            newErr.push(Math.abs(runMs(run, before, factor).ms - run.ms) / run.ms);
        }
        // What each way would have said before correction, against what happened, is what it learns from.
        oldRecords.push({ estMs: legacyMs(run, before), actualMs: run.ms });
        newRecords.push({ estMs: runMs(run, before).ms, actualMs: run.ms, provider: run.provider, kind: run.kind, ...(run.size ? { size: run.size } : {}) });
    }
    return { runs: oldErr.length, oldError: median(oldErr), newError: median(newErr) };
}
/** The old correction: median of the last 30 ratios (1 with fewer than 3), before its 0.5-2 limits. */
function oldMedian(records) {
    const r = records.slice(-30).map((x) => x.actualMs / x.estMs);
    return r.length < 3 ? 1 : median(r);
}
/** The old estimate (steps always used when at least 2 runs have steps), without correction. */
function legacyMs(t, history) {
    const tiers = [
        (s) => s.provider === t.provider && !!t.model && s.model === t.model && s.kind === t.kind,
        (s) => s.provider === t.provider && s.kind === t.kind,
        (s) => s.kind === t.kind,
        () => true,
    ];
    for (const [i, pick] of tiers.entries()) {
        const got = history.filter((s) => pick(s) && s.ms > 0);
        if (got.length >= (i === 3 ? 1 : 2) || (got.length === 1 && i === 0)) {
            const perStep = t.estSteps ? got.filter((s) => s.steps).map((s) => s.ms / s.steps) : [];
            return Math.max(MIN_MS, perStep.length >= 2 ? median(perStep) * t.estSteps : median(got.map((s) => s.ms)));
        }
    }
    return Math.max(MIN_MS, (t.estSteps ?? 10) * FALLBACK_MS_PER_STEP);
}
/** What a build takes when none was measured yet (ms). */
export const DEFAULT_BUILD_MS = 12 * 60_000;
/** When a build that started at `startedAt` is ready, from past build durations (ms). */
export function estimateBuild(startedAt, pastMs, now) {
    const good = pastMs.filter((x) => x > 0).slice(-20);
    const total = good.length ? median(good) : DEFAULT_BUILD_MS;
    const readyAt = Math.max(now + 60_000, startedAt + total);
    return { estMinutes: Math.max(1, Math.round((readyAt - now) / 60_000)), readyAt, samples: good.length };
}
/**
 * Remaining time per category: the sum of its open tasks' own run times (not their waiting) divided by the pace, i.e.
 * how many providers work at once (`parallel`, at least 1). `own` gives each open task's category and run minutes.
 */
export function estimateCategories(own, now, parallel = 1) {
    const by = new Map();
    for (const o of own) {
        const c = by.get(o.category) ?? { open: 0, min: 0 };
        c.open++;
        c.min += o.runMinutes;
        by.set(o.category, c);
    }
    return [...by.entries()].map(([category, c]) => {
        const estMinutes = Math.max(1, Math.round(c.min / Math.max(1, parallel)));
        return { category, open: c.open, estMinutes, etaAt: now + estMinutes * 60_000 };
    });
}
/** "~12 min" / "~1 h 5 min" (English; the web has its own Hebrew text). */
export function minutesText(m) {
    return m < 60 ? `~${m} min` : `~${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
