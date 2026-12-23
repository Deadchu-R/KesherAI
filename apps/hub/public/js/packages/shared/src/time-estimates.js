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
    const tiers = [
        ["model", (s) => s.provider === t.provider && !!t.model && s.model === t.model && s.kind === t.kind],
        ["provider", (s) => s.provider === t.provider && s.kind === t.kind],
        ["kind", (s) => s.kind === t.kind],
        ["all", () => true],
    ];
    for (const [basis, pick] of tiers) {
        const got = history.filter((s) => pick(s) && s.ms > 0);
        if (got.length >= (basis === "all" ? 1 : 2) || (got.length === 1 && basis === "model")) {
            // With a step estimate and enough measured steps, the size counts: time per step times this task's steps.
            const perStep = t.estSteps ? got.filter((s) => s.steps).map((s) => s.ms / s.steps) : [];
            const ms = perStep.length >= 2 ? median(perStep) * t.estSteps : median(got.map((s) => s.ms));
            return { ms: Math.max(MIN_MS, ms * correction), basis };
        }
    }
    return { ms: Math.max(MIN_MS, (t.estSteps ?? 10) * FALLBACK_MS_PER_STEP * correction), basis: "steps" };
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
            const { ms, basis } = runMs(t, history, correction);
            const left = t.running && t.startedAt ? Math.max(MIN_MS / 2, ms - (now - t.startedAt)) : ms;
            free.sort((a, b) => a - b);
            const start = t.running ? now : free[0];
            const end = start + left;
            free[0] = end;
            out.push({ id: t.id, estMinutes: Math.max(1, Math.round((end - now) / 60_000)), etaAt: end, basis });
        }
    }
    return out;
}
/**
 * The factor the next estimates are scaled by: the median of actual / estimated over the recent records, kept between
 * 0.5 and 2 so one odd run cannot swing it. 1 when there are fewer than 3 records.
 */
export function accuracyFactor(records) {
    const r = records.filter((x) => x.estMs > 0 && x.actualMs > 0).slice(-30).map((x) => x.actualMs / x.estMs);
    return r.length < 3 ? 1 : Math.min(2, Math.max(0.5, median(r)));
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
        c.min += Number.isFinite(o.runMinutes) ? o.runMinutes : 0;
        by.set(o.category, c);
    }
    return [...by.entries()].map(([category, c]) => {
        const estMinutes = Math.max(1, Math.round(c.min / Math.max(1, Number.isFinite(parallel) ? parallel : 1)));
        return { category, open: c.open, estMinutes, etaAt: now + estMinutes * 60_000 };
    });
}
/** "~12 min" / "~1 h 5 min" (English; the web has its own Hebrew text). */
export function minutesText(m) {
    return m < 60 ? `~${m} min` : `~${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
