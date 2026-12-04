/** The defaults: off, 3 failures, 60 minutes. */
export const LEAD_ALERT_DEFAULTS = { on: false, count: 3, windowMin: 60 };
/** The allowed ranges, for the route and the page. */
export const LEAD_ALERT_LIMITS = { count: { min: 2, max: 20 }, windowMin: { min: 5, max: 1440 } };
/** Settings with defaults filled in and numbers kept inside their ranges. */
export function leadAlertSettings(raw) {
    const clamp = (v, d, r) => (typeof v === "number" && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, Math.round(v))) : d);
    return { on: raw?.on === true, count: clamp(raw?.count, LEAD_ALERT_DEFAULTS.count, LEAD_ALERT_LIMITS.count), windowMin: clamp(raw?.windowMin, LEAD_ALERT_DEFAULTS.windowMin, LEAD_ALERT_LIMITS.windowMin) };
}
/** The kind of a failure side (`user` is never alerted, so it has none). */
export function alertKindOf(side) {
    if (side === "user")
        return undefined;
    return side === "provider" || side === "ours" || side === "model" ? side : "other";
}
/** The words of each kind in an alert (English: Claude reads them). */
const KIND_WORDS = {
    provider: "provider-side limits or errors (quota, rate limit, outage, key)",
    ours: "KesherAI's own guards (privacy guard, path or command rules)",
    model: "the model produced no output or failed its own checks",
    other: "no recognised cause",
};
const KEEP_MS = 24 * 3_600_000;
const MAX_EVENTS = 200;
/** Keeps the recent failures and says when an alert is due. */
export class FailureWatch {
    events = [];
    /** Per provider: failures in a row (a success clears it). */
    streak = new Map();
    /** When each kind (`kind:x`) and each streak (`streak:provider`) last spoke. */
    spoke = new Map();
    /** A run failed. Stops by the user are ignored. */
    fail(e) {
        if (alertKindOf(e.side) === undefined)
            return;
        this.events.push(e);
        if (this.events.length > MAX_EVENTS)
            this.events.splice(0, this.events.length - MAX_EVENTS);
        this.streak.set(e.provider, [...(this.streak.get(e.provider) ?? []), e].slice(-50));
    }
    /** A run of this provider succeeded: its streak starts over. */
    ok(provider) {
        this.streak.delete(provider);
    }
    /**
     * The alerts due now (and marks them as sent). Call it after each failure.
     *
     * @param now - The clock (ms).
     * @param s - The settings (`on` is the caller's check).
     */
    due(now, s) {
        const win = s.windowMin * 60_000;
        this.events = this.events.filter((e) => now - e.at <= KEEP_MS);
        const out = [];
        const covered = new Set();
        for (const kind of ["provider", "ours", "model", "other"]) {
            const key = `kind:${kind}`;
            const last = this.spoke.get(key) ?? -Infinity;
            if (now - last < win)
                continue;
            const hits = this.events.filter((e) => alertKindOf(e.side) === kind && now - e.at <= win && e.at > last);
            if (hits.length < s.count)
                continue;
            this.spoke.set(key, now);
            for (const h of hits) {
                covered.add(h.provider);
                this.streak.delete(h.provider);
                this.spoke.set(`streak:${h.provider}`, now);
            }
            out.push({ kind: "failure-summary", text: summary(`${hits.length} failures in ${s.windowMin} min`, kind, hits) });
        }
        for (const [provider, run] of this.streak) {
            const key = `streak:${provider}`;
            if (run.length < s.count || covered.has(provider) || now - (this.spoke.get(key) ?? -Infinity) < win)
                continue;
            this.spoke.set(key, now);
            this.streak.delete(provider);
            out.push({ kind: "failure-summary", text: summary(`${provider} failed ${run.length} runs in a row`, alertKindOf(run[run.length - 1].side), run) });
        }
        return out;
    }
}
/** The one-paragraph summary: what happened, the kind, the task ids, the providers and the last reason. */
function summary(head, kind, hits) {
    const ids = [...new Set(hits.map((h) => h.taskId))];
    const providers = [...new Set(hits.map((h) => h.provider))];
    const codes = [...new Set(hits.map((h) => h.code).filter(Boolean))];
    const last = hits[hits.length - 1];
    return `${head}: ${KIND_WORDS[kind]}. Tasks: ${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ` (+${ids.length - 5})` : ""}. Providers: ${providers.join(", ")}${codes.length ? `. Codes: ${codes.slice(0, 4).join(", ")}` : ""}. Last: ${last.reason}`;
}
/**
 * The alerts for failed GitHub runs not told before (a release build or a security check on the main branch).
 *
 * @param runs - The latest completed runs, newest first.
 * @param told - The run ids already told (updated here).
 * @returns The messages, at most one per run, in the same channel kind.
 */
export function failedRunAlerts(runs, told) {
    const out = [];
    for (const r of runs) {
        if (told.has(r.id) || !["failure", "timed_out", "startup_failure"].includes(r.conclusion))
            continue;
        told.add(r.id);
        out.push({ kind: "failure-summary", text: `GitHub run failed on main: "${r.name.replace(/[^\w .:/()-]/g, "").slice(0, 60)}" (${r.conclusion}, run ${r.id}). A release build or the security check needs a look.` });
    }
    return out;
}
