/** Which executors may take each kind (anything else in a saved order is dropped). */
export const FAILOVER_TARGETS = {
    code: ["ghostcli", "opencode", "gemini-code", "antigravity", "local"],
    research: ["gemini", "ghostcli", "antigravity"],
};
/**
 * The defaults (Roee, 27.11): code GhostCLI → OpenCode Go (its free models first, inside its own runner) → Gemini code (the free key, S/M, safe tasks) → Antigravity
 * (waits for the Run tap) → the local model for small tasks; research Gemini → GhostCLI → Antigravity.
 */
export const FAILOVER_DEFAULTS = { enabled: true, moveManual: true, askFirst: true, code: [...FAILOVER_TARGETS.code], research: [...FAILOVER_TARGETS.research] };
/**
 * A fallback order as the user saved it, cleaned: only the kind's executors, each once; the ones left out keep their
 * default place at the end (so a new executor is never lost from an older saved order).
 *
 * @param kind - The task kind.
 * @param saved - What was saved (anything).
 * @returns The order.
 */
export function cleanFailoverOrder(kind, saved) {
    const allowed = FAILOVER_TARGETS[kind];
    const given = Array.isArray(saved) ? saved.filter((x) => allowed.includes(x)) : [];
    return [...new Set([...given, ...allowed])];
}
/** How many of a provider's last counted runs must all have failed for it to count as failing. */
export const FAILING_RUNS = 3;
/**
 * Whether a provider's recent runs keep failing (15.12: GhostCLI had 0 done and 7 failed that day, yet every Codex task
 * was moved to it). Counted: its runs of the last 24 hours that ended on its own side (done, partial, failed); limits, KesherAI's own stops (a `why` other than `server`), hand-offs and check messages are left out. Failing: the last
 * {@link FAILING_RUNS} counted runs all failed. One run that finishes clears it.
 *
 * @param runs - Its run log, oldest first (RelayRun-shaped).
 * @param now - The clock (ms).
 */
export function keepsFailing(runs, now) {
    const counted = (runs ?? []).filter((r) => now - r.at < 86_400_000 && (!r.why || r.why === "server") && ["done", "partial", "failed"].includes(r.status));
    const last = counted.slice(-FAILING_RUNS);
    return last.length === FAILING_RUNS && last.every((r) => r.status === "failed");
}
/** The most times a task moves without having started anywhere in between (no endless juggling). */
export const MAX_QUOTA_MOVES = 3;
/**
 * Whether an automatic move (quota failover, rescue, stale move, handoff) may not target this executor: Antigravity needs
 * the owner's OK for every run, so nothing moves a task TO it by itself, even when GhostCLI is down (r-20261220-65).
 * A task that finds no other executor waits, and its note says why ({@link NO_AUTO_ANTIGRAVITY}).
 *
 * @param to - The executor a move would target.
 */
export function noAutoMoveTo(to) {
    return to === "antigravity";
}
/** The note a waiting task shows (board and phone) when only Antigravity is left: it waits instead of moving there. */
export const NO_AUTO_ANTIGRAVITY = "Waits: Antigravity needs your OK for every run, so nothing moves there by itself; it goes to another executor when one has room, or ask the lead chat.";
/** Statuses of a task that has not started (or stopped on its quota) and may move. */
const MOVABLE = new Set(["waiting", "queued", "deferred-quota"]);
/**
 * Why a task may not go to an executor (the safety rules), or undefined when it may.
 *
 * @param t - The task.
 * @param to - The executor.
 * @param room - What the executor can do now.
 * @returns The reason in English, or undefined.
 */
export function failoverBlock(t, to, room) {
    // A design task waits for the design agents (kesher_next_design): no code executor takes it.
    if (t.kind === "design")
        return `${to} does not take design tasks`;
    const kind = t.kind === "research" ? "research" : "code";
    if (!FAILOVER_TARGETS[kind].includes(to))
        return `${to} does not take ${kind} tasks`;
    if (!room)
        return `${to} is not set up`;
    if (room.extraCost)
        return `${to} would cost extra money`;
    if (t.sensitive && to !== "antigravity")
        return "a security-sensitive task goes only to Antigravity";
    if (room.relay && !t.relayOk)
        return "not safe for a relay";
    if (room.training && !t.trainOk)
        return "not safe for a service that may train";
    if (room.maxSize && (t.size === "L" || (room.maxSize === "S" && t.size !== "S")))
        return `${to} takes only ${room.maxSize === "S" ? "small" : "small and medium"} tasks`;
    if (to === "local" && (t.size !== "S" || t.risk !== "low"))
        return "the local model takes only small low-risk tasks";
    // Gemini code runs only low-risk tasks (safeForTrainingProvider); a moved task it refuses ended "failed" (12.12:
    // r-20261212-10, a normal-risk task, moved there twice while GhostCLI was at its daily cap).
    if (to === "gemini-code" && t.risk !== "low")
        return "Gemini code takes only low-risk tasks";
    // Big work stays off OpenCode Go (Roee, 21.11: L tasks go to Antigravity, or to GhostCLI when safe).
    if (to === "opencode" && t.size === "L")
        return "L tasks stay off OpenCode Go";
    if (!room.open)
        return `${to} has no quota now`;
    if (room.failing)
        return `${to} keeps failing`;
    return undefined;
}
/**
 * The order to try for a task: its own preference first (when it is one of the kind's executors), then the settings'
 * order for its kind.
 *
 * @param t - The task.
 * @param s - The settings.
 * @returns The executors, each once.
 */
export function failoverOrder(t, s) {
    // A design task fails over like a code task.
    const kind = t.kind === "research" ? "research" : "code";
    const order = cleanFailoverOrder(kind, s[kind]);
    const own = FAILOVER_TARGETS[kind].includes(t.executor) ? [t.executor] : [];
    return [...new Set([...own, ...order])];
}
/**
 * Decides whether a waiting task moves because its executor has no quota now, and where.
 *
 * @param t - The task.
 * @param rooms - Each executor's room now (the task's own executor included, even when it is not a target).
 * @param s - The settings.
 * @returns `stay` (with why), `move` to an executor, or `ask` (a hand-picked task while "move my tasks too" is off).
 */
export function pickFailover(t, rooms, s) {
    if (!s.enabled)
        return { action: "stay", why: "the failover is off" };
    // No bounce: a task that runs (or waits for a step's answer) stays where it is.
    if (!MOVABLE.has(t.status))
        return { action: "stay", why: "it is not waiting" };
    // A named executor is a preference, not a lock; "only this executor" is the lock (the user chose to wait).
    if (t.onlyThis)
        return { action: "stay", why: "only this executor" };
    if ((t.moves ?? 0) >= MAX_QUOTA_MOVES)
        return { action: "stay", why: "it already moved too many times without starting" };
    // Claude's Opus agent has no quota here: it is never moved.
    if (t.runBy === "opus")
        return { action: "stay", why: "Claude's own agent" };
    const here = rooms[t.runBy];
    if (!here || here.open)
        return { action: "stay", why: "its executor has quota" };
    const back = here.until;
    const handPicked = t.executor !== "auto";
    const ok = failoverOrder(t, s).filter((to) => !noAutoMoveTo(to) && to !== t.runBy && to !== t.movedFrom?.from && !t.movedFrom?.via?.includes(to) && !failoverBlock(t, to, rooms[to]));
    // The one with the most quota left first; a target that waits for the user's Run tap comes after those that start by
    // themselves; the settings' order breaks ties (the sort is stable).
    const rank = (to) => (rooms[to]?.needsTap ? -1 : 0) + (rooms[to]?.left ?? 0.5);
    const to = [...ok].sort((a, b) => rank(b) - rank(a))[0];
    if (to) {
        if (handPicked && !s.moveManual)
            return { action: "ask", to, ...(back ? { back } : {}) };
        return { action: "move", to, ...(back ? { back } : {}) };
    }
    return { action: "stay", why: rooms.antigravity?.open && failoverOrder(t, s).includes("antigravity") ? NO_AUTO_ANTIGRAVITY : "no other executor has quota and may take it" };
}
/** Default hours an Antigravity task may wait for the user's Run tap before it moves to an automatic executor (Roee, 30.11). */
export const STALE_RUN_DEFAULT_HOURS = 12;
/**
 * The hours setting as a number: absent = the default, 0 (or a bad value) = off, capped at one week.
 *
 * @param saved - `InboxSettings.moveStaleHours` as stored.
 * @returns Hours, 0 meaning off.
 */
export function staleRunHours(saved) {
    if (saved === undefined || saved === null)
        return STALE_RUN_DEFAULT_HOURS;
    const n = Number(saved);
    return Number.isFinite(n) && n > 0 ? Math.min(168, n) : 0;
}
/**
 * The history line a stale-Run move writes on the task (the runner) and that Settings > Task inbox shows as a live
 * preview, so both always read the same.
 *
 * @param hours - How long the task waited, from {@link staleRunHours}.
 * @param to - The executor it moved to, or a chain step (`claude`: Claude's lead channel; `auto` only in the preview).
 * @returns The line, e.g. "moved after 12 h without Run → OpenCode Go".
 */
export function staleMoveLine(hours, to) {
    return `moved after ${hours} h without Run → ${to === "antigravity" || to === "gemini" ? EXECUTOR_NAMES[to] : staleStepName(to)}`;
}
/** The name of the chain's last step in lines and lists (Claude's lead channel, not the Claude Code executor). */
export const STALE_LEAD_NAME = "Claude (lead)";
/**
 * A chain step's name in English (the page shows Hebrew next to it).
 *
 * @param step - The step.
 */
export function staleStepName(step) {
    return step === "auto" ? "Another available agent" : step === "claude" ? STALE_LEAD_NAME : EXECUTOR_NAMES[step];
}
/**
 * The executor a stale-Run move goes to first: the first one in the code order that starts by itself (not Antigravity,
 * which needs a tap). The move still skips it when it has no quota then (see {@link pickStaleMove}).
 *
 * @param order - The code failover order as saved (cleaned here).
 * @returns The executor, or undefined when the order has none that starts by itself.
 */
export function staleBackup(order) {
    return cleanFailoverOrder("code", order).find((x) => x !== "antigravity");
}
/** The steps a saved chain may hold (anything else is dropped). */
export const STALE_STEPS = ["ghostcli", "opencode", "gemini-code", "local", "auto", "claude"];
/** The default chain (Roee, 6.12): GhostCLI first, then any other available executor, and if none, Claude takes it. */
export const STALE_CHAIN_DEFAULTS = ["ghostcli", "auto", "claude"];
/**
 * A saved chain, cleaned: only known steps, each once; `auto` and `claude` are always there (added at the end when left
 * out), so a task never waits forever because of an edited chain.
 *
 * @param saved - What was saved (anything).
 * @returns The chain.
 */
export function cleanStaleChain(saved) {
    const given = Array.isArray(saved) ? saved.filter((x) => STALE_STEPS.includes(x)) : [];
    if (!given.length)
        return [...STALE_CHAIN_DEFAULTS];
    return [...new Set([...given, "auto", "claude"])];
}
/**
 * The chain to use, with the move from older settings: a saved chain is cleaned; an older single backup agent (one
 * value instead of a list) becomes the chain with the same first step; with nothing saved, the first step is the agent
 * the older setting used (the first in the code order that starts by itself), so a customized code order keeps its
 * backup first. With the default code order this is {@link STALE_CHAIN_DEFAULTS}.
 *
 * @param saved - `InboxSettings.staleChain` as stored (a list, a single step, or absent).
 * @param codeOrder - The code failover order as saved, for settings from before the chain.
 * @returns The chain.
 */
export function staleChainOf(saved, codeOrder) {
    if (Array.isArray(saved))
        return cleanStaleChain(saved);
    const first = typeof saved === "string" ? saved : staleBackup(codeOrder);
    return cleanStaleChain(first ? [first, ...STALE_CHAIN_DEFAULTS] : []);
}
/**
 * Decides whether an Antigravity task that waits for the user's Run tap has waited too long and where it goes, walking
 * the backup chain in order: an executor step moves it there when that executor is open and may take it; `auto` moves
 * it to the roomiest automatic executor of the code order (the same safety checks and ranking as {@link pickFailover});
 * `claude` sends it to Claude's lead channel. Antigravity must never start without the user's tap, so only the waiting
 * is cut short, never the rule; never to a target that itself needs a tap. A private or security-restricted task keeps
 * its restrictions: it skips every executor step and can only reach `claude`. A hand-locked task ("only this executor")
 * or one that already moved too often stays.
 *
 * @param t - The task.
 * @param rooms - Each executor's room now.
 * @param s - The failover settings (the order of executors).
 * @param waitedMs - How long the task has waited for the tap (ms).
 * @param hours - The threshold from {@link staleRunHours}; 0 = off.
 * @param chain - The backup chain ({@link staleChainOf}); default {@link STALE_CHAIN_DEFAULTS}.
 * @param leadSent - The task was already sent to Claude's channel: the `claude` step is passed over (no second message).
 * @returns `stay` (with why), `move` to an executor, or `lead`.
 */
export function pickStaleMove(t, rooms, s, waitedMs, hours, chain = STALE_CHAIN_DEFAULTS, leadSent = false) {
    if (hours <= 0)
        return { action: "stay", why: "moving stale tasks is off" };
    if (t.runBy !== "antigravity" || t.status !== "waiting")
        return { action: "stay", why: "it is not an Antigravity task waiting for Run" };
    if (waitedMs < hours * 3_600_000)
        return { action: "stay", why: "it has not waited long enough" };
    if (t.onlyThis)
        return { action: "stay", why: "only this executor" };
    if ((t.moves ?? 0) >= MAX_QUOTA_MOVES)
        return { action: "stay", why: "it already moved too many times without starting" };
    const restricted = t.sensitive || !t.relayOk || !t.trainOk;
    const order = failoverOrder(t, s);
    const fits = (to) => !restricted && order.includes(to) && to !== "antigravity" && !rooms[to]?.needsTap && to !== t.movedFrom?.from && !t.movedFrom?.via?.includes(to) && !failoverBlock(t, to, rooms[to]);
    for (const step of cleanStaleChain(chain)) {
        if (step === "claude") {
            if (!leadSent)
                return { action: "lead", why: restricted ? "private or security-restricted: only Claude may take it" : "no automatic executor has quota and may take it" };
        }
        else if (step === "auto") {
            const to = order.filter(fits).sort((a, b) => (rooms[b]?.left ?? 0.5) - (rooms[a]?.left ?? 0.5))[0];
            if (to)
                return { action: "move", to };
        }
        else if (fits(step))
            return { action: "move", to: step };
    }
    return { action: "stay", why: restricted ? "private or security-restricted" : "no automatic executor has quota and may take it" };
}
/**
 * The reason line of a move, for the task's note: why the first executor cannot take it and what the new one has left
 * ("GhostCLI cooling down till 10:58, OpenCode Go has 47/60 left").
 *
 * @param from - The first executor's name.
 * @param here - Its room (its `reason`).
 * @param to - The new executor's name.
 * @param room - Its room (its `leftText`).
 */
export function failoverWhy(from, here, to, room) {
    return `${from} ${here?.reason ?? "has no quota"}, ${to} ${room?.leftText ? `has ${room.leftText}` : "has quota"}`;
}
/** Display names of the executors (the task row and the hub use them in "moved from X"). */
export const EXECUTOR_NAMES = {
    antigravity: "Antigravity",
    ghostcli: "GhostCLI",
    opencode: "OpenCode Go",
    gemini: "Gemini",
    "gemini-code": "Gemini code",
    "gemini-chat": "Gemini chat",
    local: "Local model",
    claude: "Claude Code",
    codex: "Codex",
    opus: "Claude Opus",
};
