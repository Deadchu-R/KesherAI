/**
 * What is left of every provider the PC's agents use, as one small snapshot for the hub page's Quotas section
 * (Roee, 27.11: "info on the usage of every option", "in the hub too I want info on quotas").
 *
 * {@link buildProviderQuotas} turns what the PC already knows (the task inbox's state, the free cloud helpers' state,
 * the local engine) into rows of names, numbers and times only: no keys, no paths, no prompts, no error texts.
 * {@link cleanProviderQuotas} is the strict reader the hub page uses on what arrives (lengths and numbers capped).
 * Nothing is guessed: a value the PC does not know is left out, and the page shows "unknown".
 *
 * Pure (no I/O), so it runs on the PC, in the hub page and in tests alike.
 */
import { unlimited } from "./daily-limit.js";
import { antigravityReadingStale } from "./task-inbox.js";
import { EXECUTOR_NAMES } from "./quota-failover.js";
/** Limits of the snapshot (the cleaner enforces them on what arrives). */
export const QUOTA_LIMITS = { items: 24, bars: 8, nameChars: 60, labelChars: 40, moves: 6, sources: 8 };
/** A share under this counts as low. */
const LOW = 0.2;
const DAY_MS = 86_400_000;
/** The next UTC midnight after `now`: when the PC's day counters (task inbox, free helpers) start again. */
export const nextUtcDay = (now) => (Math.floor(now / DAY_MS) + 1) * DAY_MS;
/**
 * Antigravity's quota group of a model (models of one group share one allowance): Claude and GPT-OSS models share a
 * pool, Gemini Flash has its own, the other Gemini models theirs.
 *
 * @param name - The model's name as Antigravity reports it.
 * @returns The group's label.
 */
export function antigravityGroup(name) {
    if (/claude|gpt|opus|sonnet/i.test(name))
        return "Claude / GPT";
    if (/flash/i.test(name))
        return "Gemini Flash";
    if (/gemini/i.test(name))
        return "Gemini Pro";
    return name.slice(0, QUOTA_LIMITS.labelChars);
}
/** A row's state from its bars: out when every bar is used up, low when one is under {@link LOW}. */
function stateOf(bars) {
    const shares = bars.map(shareLeft).filter((x) => x !== undefined);
    if (!shares.length)
        return "unknown";
    if (shares.every((s) => s <= 0))
        return "out";
    return shares.some((s) => s < LOW) ? "low" : "ok";
}
/**
 * The share left of a bar: its own share, or 1 - used/limit when counted against a limit.
 *
 * @param b - The bar.
 * @returns 0..1, or undefined when it is not known.
 */
export function shareLeft(b) {
    if (b.left !== undefined)
        return b.left;
    if (b.used !== undefined && b.limit)
        return Math.max(0, 1 - b.used / b.limit);
    return undefined;
}
/** The file name of a model, without its folder or `.gguf` (never a path). */
const fileName = (s) => (s.split(/[\\/]/).pop() ?? "").replace(/\.gguf$/i, "").slice(0, QUOTA_LIMITS.nameChars);
/**
 * Builds the Quotas snapshot from what the PC knows. The task agents come first (always listed, "unknown" when there
 * is no reading), then each connected free service of the inbox, then each set-up free cloud helper of chats.
 *
 * @param input - The inbox and free cloud state, and the clock.
 * @returns The rows (names, numbers and times only).
 */
export function buildProviderQuotas(input) {
    const { now, inbox = {} } = input;
    const out = [];
    const later = (t) => (t !== undefined && t > now ? t : undefined);
    // Antigravity: one bar per model group (the lowest share of the group, the earliest reset).
    const ag = inbox.agQuota;
    // An old reading (reset time passed, or over 6 hours without one, or a run succeeded since) is "not read lately", never "out".
    const agStale = !!ag && antigravityReadingStale(ag, now, inbox.agOkAt);
    const groups = new Map();
    for (const m of ag?.models ?? []) {
        const label = antigravityGroup(m.name);
        const g = groups.get(label);
        const left = Math.max(0, Math.min(1, m.left));
        const resetAt = later(m.resetAt);
        if (!g)
            groups.set(label, { label, left, ...(resetAt ? { resetAt } : {}) });
        else {
            g.left = Math.min(g.left ?? 1, left);
            if (resetAt && (!g.resetAt || resetAt < g.resetAt))
                g.resetAt = resetAt;
        }
    }
    const agBars = agStale ? [] : [...groups.values()];
    const agUntil = later(inbox.quota?.until);
    out.push({ id: "antigravity", kind: "antigravity", group: "tasks", name: "Antigravity", state: agUntil ? "out" : stateOf(agBars), bars: agBars, ...(agUntil ? { until: agUntil } : {}), ...(ag ? { readAt: ag.at } : {}), ...(agStale && !agUntil ? { stale: true } : {}) });
    // GhostCLI: no quota is published; its health check and its run counts say whether "unlimited" holds.
    const r = inbox.relay;
    if (r) {
        const dayStart = nextUtcDay(now) - DAY_MS;
        const todays = r.recent.filter((x) => x.at >= dayStart && x.status !== "probe-ok" && x.status !== "probe-failed");
        const count = (s) => todays.filter((x) => x.status === s).length;
        const h = r.health;
        const limitedRecently = r.lastRateLimitAt !== undefined && now - r.lastRateLimitAt < 60 * 60_000;
        out.push({
            id: "ghostcli",
            kind: "ghostcli",
            group: "tasks",
            name: "GhostCLI",
            state: h && !h.ok ? "low" : limitedRecently ? "low" : h || r.runs ? "ok" : "unknown",
            bars: [],
            // The whole day from the report (14.12: `recent` holds only the last 20 attempts, so the day read "20 runs"), with
            // only failures on GhostCLI's side counted; the last 20 are the fallback for an older report.
            today: r.today ? { runs: r.today.runs, done: r.today.done, partial: r.today.partial, failed: r.today.failed, rateLimited: r.today.rateLimited } : { runs: todays.length, done: count("done"), partial: count("partial"), failed: todays.filter((x) => x.status === "failed" && (!x.why || x.why === "server")).length, rateLimited: count("rate-limited") },
            ...(r.today?.byTask.tasks ? { todayByTask: { tasks: r.today.byTask.tasks, done: r.today.byTask.done, failed: r.today.byTask.failed, stopped: r.today.byTask.stopped, server: r.today.byTask.server, limited: r.today.byTask.limited, ...(r.today.successPct !== undefined ? { successPct: r.today.successPct } : {}) } } : {}),
            total: { runs: r.runs, done: r.done, partial: r.partial, failed: r.failed, rateLimited: r.rateLimited, ...(r.since ? { since: r.since } : {}) },
            ...(r.avgMinutes !== undefined ? { avgMinutes: r.avgMinutes } : {}),
            ...(r.byTask?.tasks ? { byTask: { tasks: r.byTask.tasks, done: r.byTask.done, failed: r.byTask.failed, stopped: r.byTask.stopped, server: r.byTask.server ?? 0, limited: r.byTask.limited, ...(r.taskSuccessPct !== undefined ? { successPct: r.taskSuccessPct } : {}), ...(r.taskSuccessPctAll !== undefined ? { successPctAll: r.taskSuccessPctAll } : {}) } } : {}),
            ...(h ? { health: { ok: h.ok, model: h.model.slice(0, QUOTA_LIMITS.nameChars), ms: h.ms, at: h.at } } : {}),
            ...(r.lastRateLimitAt ? { lastRateLimitAt: r.lastRateLimitAt } : {}),
            ...(r.recent[0] ? { readAt: Math.max(r.recent[0].at, h?.at ?? 0) } : h ? { readAt: h.at } : {}),
        });
    }
    else
        out.push({ id: "ghostcli", kind: "ghostcli", group: "tasks", name: "GhostCLI", state: "unknown", bars: [] });
    // OpenCode Go: today's tasks against the daily cap; blocked after a 429 or a used-up plan. The monthly share is not reported.
    const oc = inbox.opencode;
    if (oc) {
        const cap = inbox.opencodeDailyCap;
        const until = later(oc.until);
        const bar = { label: "day", used: oc.used, ...(cap && !unlimited(cap) ? { limit: cap } : {}), ...(cap && oc.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
        out.push({ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: !oc.ready ? "off" : until ? "out" : stateOf([bar]), bars: [bar], ...(until ? { until } : {}), readAt: now });
    }
    else
        out.push({ id: "opencode", kind: "opencode", group: "tasks", name: "OpenCode Go", state: "unknown", bars: [] });
    // Gemini code: today's tasks against its cap; blocked after a 429 or a quota error on the free key.
    const gcode = inbox.geminiCode;
    if (gcode) {
        const cap = inbox.geminiCodeDailyCap;
        const until = later(gcode.until);
        const bar = { label: "day", used: gcode.used, ...(cap && !unlimited(cap) ? { limit: cap } : {}), ...(cap && gcode.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
        out.push({ id: "gemini-code", kind: "gemini-code", group: "tasks", name: EXECUTOR_NAMES["gemini-code"], state: !gcode.ready ? "off" : until ? "out" : stateOf([bar]), bars: [bar], ...(until ? { until } : {}), readAt: now });
    }
    // Gemini chat: today's diffs against its cap (the agent runs in a Gemini chat, so no key and no cooldown here).
    const gchat = inbox.geminiChat;
    if (gchat) {
        const cap = inbox.geminiChatDailyCap;
        const bar = { label: "day", used: gchat.used, ...(cap && !unlimited(cap) ? { limit: cap } : {}), ...(cap && gchat.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
        out.push({ id: "gemini-chat", kind: "gemini-chat", group: "tasks", name: EXECUTOR_NAMES["gemini-chat"], state: stateOf([bar]), bars: [bar], readAt: now });
    }
    // The inbox's free services (Gemini's free key first): today's requests against the day's limit when it is known.
    const free = inbox.free ?? [];
    const gemini = free.find((f) => f.id === "gemini");
    for (const f of gemini ? [gemini, ...free.filter((x) => x !== gemini)] : free) {
        const until = later(f.until);
        const bar = { label: "day", used: f.used, ...(f.limit ? { limit: f.limit } : {}), ...((f.limit && f.used >= f.limit) || until ? { resetAt: until ?? nextUtcDay(now) } : {}) };
        const isGemini = f.id === "gemini";
        out.push({ id: isGemini ? "gemini" : `inbox-${f.id}`.slice(0, 64), kind: isGemini ? "gemini" : "free", group: "tasks", name: f.name.slice(0, QUOTA_LIMITS.nameChars), state: until ? "out" : f.limit ? stateOf([bar]) : "ok", bars: [bar], ...(until ? { until } : {}), readAt: now });
    }
    if (!gemini)
        out.push({ id: "gemini", kind: "gemini", group: "tasks", name: "Gemini", state: "unknown", bars: [] });
    // Claude (the subscription, through Claude Code): its 5-hour and weekly windows, as Claude Code last reported them
    // (claude-usage.ts reads them every 30 minutes). Listed off, with why, when it is not installed or not signed in.
    const c = inbox.claude;
    const CLAUDE = "Claude (subscription)";
    if (c && !c.installed)
        out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: "off", bars: [], offWhy: "not-installed" });
    else if (c && (c.loggedIn === false || c.account === "none"))
        out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: "off", bars: [], offWhy: "signed-out" });
    else if (c) {
        const bars = [];
        const q = c.quota;
        if (q?.fiveHour)
            bars.push({ label: "5h", left: Math.max(0, Math.min(1, 1 - q.fiveHour.usedPercentage / 100)), resetAt: q.fiveHour.resetsAt });
        if (q?.sevenDay)
            bars.push({ label: "week", left: Math.max(0, Math.min(1, 1 - q.sevenDay.usedPercentage / 100)), resetAt: q.sevenDay.resetsAt });
        const until = later(c.blocked?.until);
        const apiKey = c.account === "api-key";
        out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: apiKey ? "off" : until ? "out" : stateOf(bars), bars, today: { runs: c.used }, ...(c.tokensToday ? { tokensToday: c.tokensToday } : {}), ...(c.cacheReadToday ? { cacheReadToday: c.cacheReadToday } : {}), ...(input.claudeWeek ? { week: input.claudeWeek.week, ...(input.claudeWeek.sources.length ? { sources: input.claudeWeek.sources.slice(0, QUOTA_LIMITS.sources) } : {}) } : {}), ...(until ? { until } : {}), ...(q ? { readAt: q.at } : {}), ...(apiKey ? { offWhy: "api-key" } : {}) });
    }
    else
        out.push({ id: "claude", kind: "claude", group: "tasks", name: CLAUDE, state: "unknown", bars: [] });
    // Codex (the ChatGPT Plus trial, 14.12): today's tasks against its cap, its limit, and its success per task with only
    // failures on Codex's side counted (as GhostCLI's). Listed only when the PC has Codex support.
    const cx = inbox.codex;
    if (cx)
        out.push(codexRow(cx, inbox.codexEnabled === true, inbox.codexDailyCap, now));
    // The local model: no quota, only whether it is loaded now.
    const l = input.local;
    if (l) {
        const model = l.loaded && l.model ? fileName(l.model) : "";
        out.push({ id: "local", kind: "local", group: "tasks", name: "Local model", state: l.loaded ? "ok" : "off", bars: [], ...(model ? { model } : {}), readAt: now });
    }
    else
        out.push({ id: "local", kind: "local", group: "tasks", name: "Local model", state: "unknown", bars: [] });
    // The Batch API (r-20261205-236): no quota, plain counters of what went through batches and the saving.
    const bt = inbox.batch;
    if (bt)
        out.push({ id: "batch-api", kind: "batch", group: "tasks", name: "Batch API", state: "ok", bars: [], batchTokens: bt.batchTokens, batchSavedUsd: bt.batchSavedUsd, readAt: now });
    // The free cloud helpers of chats that have a key: today's requests against the day's limit.
    for (const p of input.freeCloud ?? []) {
        if (!p.configured)
            continue;
        const until = later(p.until);
        const bar = { label: "day", used: p.day.used, ...(p.day.limit ? { limit: p.day.limit } : {}), ...(until ? { resetAt: until } : p.day.limit && p.day.used >= p.day.limit ? { resetAt: nextUtcDay(now) } : {}) };
        out.push({ id: `cloud-${p.id}`.slice(0, 64), kind: "free", group: "chat", name: (p.name ?? p.id).slice(0, QUOTA_LIMITS.nameChars), state: !p.enabled || p.state === "off" ? "off" : until ? "out" : p.day.limit ? stateOf([bar]) : "ok", bars: [bar], ...(p.tokensToday ? { tokensToday: p.tokensToday } : {}), ...(until ? { until } : {}), readAt: now });
    }
    // A usage limit seen mid-run keeps its provider out until the reset, whatever its counters say.
    for (const l of inbox.limits ?? []) {
        const row = out.find((r) => r.id === l.provider && r.group === "tasks");
        const until = later(l.until);
        if (row && until && row.state !== "off")
            Object.assign(row, { state: "out", until: Math.max(until, row.until ?? 0) });
    }
    // Where the work of each task agent went while it was out (the row ids are the executors' ids).
    for (const row of out) {
        const to = new Map();
        for (const m of inbox.moves ?? [])
            if (m.from === row.id && row.group === "tasks")
                to.set(EXECUTOR_NAMES[m.to], (to.get(EXECUTOR_NAMES[m.to]) ?? 0) + 1);
        if (to.size)
            row.movedTo = [...to].map(([name, tasks]) => ({ name, tasks })).slice(0, QUOTA_LIMITS.moves);
    }
    return out.slice(0, QUOTA_LIMITS.items);
}
/**
 * Codex's Quotas row: off with why (not installed, signed out, an API key, or turned off), else today's tasks against the
 * cap, out until a limit's end, and the trial report per task (only failures on Codex's side count).
 *
 * @param cx - Codex's state.
 * @param enabled - Settings › Task inbox › Codex is on.
 * @param cap - Its daily cap.
 * @param now - The clock (ms).
 */
function codexRow(cx, enabled, cap, now) {
    const base = { id: "codex", kind: "codex", group: "tasks", name: EXECUTOR_NAMES.codex };
    const r = cx.report;
    const until = cx.until !== undefined && cx.until > now ? cx.until : undefined;
    const bar = { label: "day", used: cx.used, ...(cap && !unlimited(cap) ? { limit: cap } : {}), ...(cap && cx.used >= cap ? { resetAt: nextUtcDay(now) } : {}) };
    const offWhy = !cx.installed ? "not-installed" : cx.loggedIn === false || cx.account === "none" ? "signed-out" : cx.account === "api-key" ? "api-key" : undefined;
    const d = r?.today;
    return {
        ...base,
        state: offWhy || !enabled ? "off" : until ? "out" : stateOf([bar]),
        bars: cx.installed ? [bar] : [],
        ...(offWhy ? { offWhy } : {}),
        ...(d ? { today: { runs: d.runs, done: d.done, partial: d.partial, failed: d.failed, rateLimited: d.rateLimited } } : { today: { runs: cx.used } }),
        ...(d?.byTask.tasks ? { todayByTask: { tasks: d.byTask.tasks, done: d.byTask.done, failed: d.byTask.failed, stopped: d.byTask.stopped, server: d.byTask.server, limited: d.byTask.limited, ...(d.successPct !== undefined ? { successPct: d.successPct } : {}) } } : {}),
        ...(r?.byTask?.tasks ? { byTask: { tasks: r.byTask.tasks, done: r.byTask.done, failed: r.byTask.failed, stopped: r.byTask.stopped, server: r.byTask.server ?? 0, limited: r.byTask.limited, ...(r.taskSuccessPct !== undefined ? { successPct: r.taskSuccessPct } : {}), ...(r.taskSuccessPctAll !== undefined ? { successPctAll: r.taskSuccessPctAll } : {}) } } : {}),
        ...(r?.runs ? { total: { runs: r.runs, done: r.done, partial: r.partial, failed: r.failed, rateLimited: r.rateLimited, ...(r.since ? { since: r.since } : {}) } } : {}),
        ...(r?.avgMinutes !== undefined ? { avgMinutes: r.avgMinutes } : {}),
        ...(cx.tokensToday ? { tokensToday: cx.tokensToday } : {}),
        ...(until ? { until } : {}),
        readAt: cx.checkedAt ?? now,
    };
}
const KINDS = ["antigravity", "ghostcli", "opencode", "gemini", "gemini-code", "gemini-chat", "free", "local", "claude", "codex", "batch"];
const STATES = ["ok", "low", "out", "off", "unknown"];
const OFF_WHY = ["not-installed", "signed-out", "api-key"];
const ID = /^[\w-]{1,64}$/;
/** A whole number of at least 0, below 2^53; anything else is undefined. */
const n0 = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? Math.floor(v) : undefined);
/** A text on one line, trimmed and cut. */
const line = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const opt = (k, v) => (v !== undefined ? { [k]: v } : {});
function cleanCounts(x) {
    if (!x || typeof x !== "object")
        return undefined;
    const c = x;
    const runs = n0(c.runs);
    if (runs === undefined)
        return undefined;
    return { runs, ...opt("done", n0(c.done)), ...opt("partial", n0(c.partial)), ...opt("failed", n0(c.failed)), ...opt("rateLimited", n0(c.rateLimited)) };
}
/**
 * GhostCLI's per-task counts for today from untrusted input (as {@link cleanByTask}, without the second percent).
 *
 * @param x - The raw value.
 */
function cleanTodayByTask(x) {
    const b = cleanByTask(x);
    if (!b)
        return undefined;
    const { successPctAll: _all, ...rest } = b;
    return rest;
}
/** GhostCLI's per-task counts from untrusted input: whole counts, a percent from 0 to 100. */
function cleanByTask(x) {
    if (!x || typeof x !== "object")
        return undefined;
    const c = x;
    const tasks = n0(c.tasks);
    if (tasks === undefined)
        return undefined;
    const pct = n0(c.successPct);
    const all = n0(c.successPctAll);
    return { tasks, done: n0(c.done) ?? 0, failed: n0(c.failed) ?? 0, stopped: n0(c.stopped) ?? 0, server: n0(c.server) ?? 0, limited: n0(c.limited) ?? 0, ...opt("successPct", pct !== undefined && pct <= 100 ? pct : undefined), ...opt("successPctAll", all !== undefined && all <= 100 ? all : undefined) };
}
/** "Where the work went" from untrusted input: one-line names and whole counts, at most {@link QUOTA_LIMITS}.moves. */
function cleanMoves(x) {
    if (!Array.isArray(x))
        return undefined;
    const out = x.slice(0, QUOTA_LIMITS.moves).flatMap((m) => {
        const r = m && typeof m === "object" ? m : {};
        const name = line(r.name, QUOTA_LIMITS.nameChars);
        const tasks = n0(r.tasks);
        return name && tasks ? [{ name, tasks }] : [];
    });
    return out.length ? out : undefined;
}
/** The 7-day totals from untrusted input (whole counts; none when both are 0). */
function cleanWeek(x) {
    const r = x && typeof x === "object" ? x : {};
    const tokens = n0(r.tokens) ?? 0;
    const cacheRead = n0(r.cacheRead) ?? 0;
    return tokens || cacheRead ? { tokens, cacheRead } : undefined;
}
/** The sources of the week from untrusted input: a known kind, a one-line label, whole counts, a share 0..1. */
function cleanSources(x) {
    if (!Array.isArray(x))
        return undefined;
    const out = x.slice(0, QUOTA_LIMITS.sources).flatMap((m) => {
        const r = m && typeof m === "object" ? m : {};
        const label = line(r.label, QUOTA_LIMITS.nameChars);
        const kind = ["tasks", "remote", "bootkeh", "chat"].includes(r.kind) ? r.kind : undefined;
        const share = typeof r.share === "number" && Number.isFinite(r.share) ? Math.max(0, Math.min(1, r.share)) : 0;
        return label && kind ? [{ kind, label, tokens: n0(r.tokens) ?? 0, cacheRead: n0(r.cacheRead) ?? 0, share }] : [];
    });
    return out.length ? out : undefined;
}
function cleanBar(x) {
    if (!x || typeof x !== "object")
        return null;
    const b = x;
    const label = line(b.label, QUOTA_LIMITS.labelChars);
    if (!label)
        return null;
    const left = typeof b.left === "number" && Number.isFinite(b.left) ? Math.max(0, Math.min(1, b.left)) : undefined;
    return { label, ...opt("left", left), ...opt("used", n0(b.used)), ...opt("limit", n0(b.limit) || undefined), ...opt("resetAt", n0(b.resetAt) || undefined), ...opt("pace", typeof b.pace === "number" && Number.isFinite(b.pace) && b.pace > 0 ? Math.min(1, b.pace) : undefined), ...opt("outAt", n0(b.outAt) || undefined) };
}
/**
 * The strict reader of a quotas snapshot from untrusted input: known kinds and states only, short one-line texts,
 * whole numbers, shares clamped to 0..1, at most {@link QUOTA_LIMITS} rows and bars. A bad row is dropped.
 *
 * @param x - What arrived.
 * @returns The clean rows.
 */
export function cleanProviderQuotas(x) {
    if (!Array.isArray(x))
        return [];
    const out = [];
    for (const raw of x.slice(0, QUOTA_LIMITS.items)) {
        if (!raw || typeof raw !== "object")
            continue;
        const q = raw;
        const name = line(q.name, QUOTA_LIMITS.nameChars);
        if (typeof q.id !== "string" || !ID.test(q.id) || !name || !KINDS.includes(q.kind))
            continue;
        const h = q.health && typeof q.health === "object" ? q.health : undefined;
        const ms = n0(h?.ms);
        const at = n0(h?.at);
        const total = cleanCounts(q.total);
        const since = n0(q.total?.since);
        const avg = typeof q.avgMinutes === "number" && Number.isFinite(q.avgMinutes) && q.avgMinutes >= 0 ? Math.round(Math.min(q.avgMinutes, 10_000) * 10) / 10 : undefined;
        const model = line(q.model, QUOTA_LIMITS.nameChars);
        out.push({
            id: q.id,
            kind: q.kind,
            group: q.group === "chat" ? "chat" : "tasks",
            name,
            state: STATES.includes(q.state) ? q.state : "unknown",
            bars: Array.isArray(q.bars) ? q.bars.slice(0, QUOTA_LIMITS.bars).map(cleanBar).filter((b) => !!b) : [],
            ...opt("today", cleanCounts(q.today)),
            ...opt("tokensToday", n0(q.tokensToday) || undefined),
            ...opt("cacheReadToday", n0(q.cacheReadToday) || undefined),
            ...opt("week", cleanWeek(q.week)),
            ...opt("sources", cleanSources(q.sources)),
            ...opt("total", total ? { ...total, ...opt("since", since || undefined) } : undefined),
            ...opt("avgMinutes", avg),
            ...opt("byTask", cleanByTask(q.byTask)),
            ...opt("todayByTask", cleanTodayByTask(q.todayByTask)),
            ...opt("health", h && ms !== undefined && at ? { ok: h.ok === true, model: line(h.model, QUOTA_LIMITS.nameChars), ms, at } : undefined),
            ...opt("until", n0(q.until) || undefined),
            ...opt("batchTokens", n0(q.batchTokens)),
            ...opt("batchSavedUsd", typeof q.batchSavedUsd === "number" && Number.isFinite(q.batchSavedUsd) && q.batchSavedUsd >= 0 ? Math.round(Math.min(q.batchSavedUsd, 1e9) * 10_000) / 10_000 : undefined),
            ...opt("lastRateLimitAt", n0(q.lastRateLimitAt) || undefined),
            ...opt("model", model || undefined),
            ...opt("readAt", n0(q.readAt) || undefined),
            ...opt("stale", q.stale === true ? true : undefined),
            ...opt("offWhy", OFF_WHY.includes(q.offWhy) ? q.offWhy : undefined),
            ...opt("movedTo", cleanMoves(q.movedTo)),
        });
    }
    return out;
}
