/** Which executors may take each kind (anything else in a saved order is dropped). */
export const FAILOVER_TARGETS = {
    code: ["ghostcli", "opencode", "gemini-code", "antigravity", "local"],
    research: ["gemini", "ghostcli", "antigravity"],
};
/**
 * The defaults (Roee, 27.11): code GhostCLI → OpenCode Go (its free models first, inside its own runner) → Gemini code (the free key, S/M, safe tasks) → Antigravity
 * (waits for the Run tap) → the local model for small tasks; research Gemini → GhostCLI → Antigravity.
 */
export const FAILOVER_DEFAULTS = { enabled: true, moveManual: true, code: [...FAILOVER_TARGETS.code], research: [...FAILOVER_TARGETS.research] };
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
/** The most times a task moves without having started anywhere in between (no endless juggling). */
export const MAX_QUOTA_MOVES = 3;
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
    // Big work stays off OpenCode Go (Roee, 21.11: L tasks go to Antigravity, or to GhostCLI when safe).
    if (to === "opencode" && t.size === "L")
        return "L tasks stay off OpenCode Go";
    if (!room.open)
        return `${to} has no quota now`;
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
    const ok = failoverOrder(t, s).filter((to) => to !== t.runBy && to !== t.movedFrom?.from && !t.movedFrom?.via?.includes(to) && !failoverBlock(t, to, rooms[to]));
    // The one with the most quota left first; a target that waits for the user's Run tap comes after those that start by
    // themselves; the settings' order breaks ties (the sort is stable).
    const rank = (to) => (rooms[to]?.needsTap ? -1 : 0) + (rooms[to]?.left ?? 0.5);
    const to = [...ok].sort((a, b) => rank(b) - rank(a))[0];
    if (to) {
        if (handPicked && !s.moveManual)
            return { action: "ask", to, ...(back ? { back } : {}) };
        return { action: "move", to, ...(back ? { back } : {}) };
    }
    return { action: "stay", why: "no other executor has quota and may take it" };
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
 * @param to - The executor it moved to.
 * @returns The line, e.g. "moved after 12 h without Run → OpenCode Go".
 */
export function staleMoveLine(hours, to) {
    return `moved after ${hours} h without Run → ${EXECUTOR_NAMES[to]}`;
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
/**
 * Decides whether an Antigravity task that waits for the user's Run tap has waited too long and moves to an executor
 * that starts by itself. Antigravity must never start without the user's tap, so only the waiting is cut short, never
 * the rule. Never for a private or security-restricted task (it keeps its restrictions), a hand-locked one ("only this
 * executor"), or one that already moved too often; never to a target that itself needs a tap. Uses the same order, safety
 * checks and ranking as {@link pickFailover}.
 *
 * @param t - The task.
 * @param rooms - Each executor's room now.
 * @param s - The failover settings (the order of executors).
 * @param waitedMs - How long the task has waited for the tap (ms).
 * @param hours - The threshold from {@link staleRunHours}; 0 = off.
 * @returns `stay` (with why) or `move` to an executor.
 */
export function pickStaleMove(t, rooms, s, waitedMs, hours) {
    if (hours <= 0)
        return { action: "stay", why: "moving stale tasks is off" };
    if (t.runBy !== "antigravity" || t.status !== "waiting")
        return { action: "stay", why: "it is not an Antigravity task waiting for Run" };
    if (waitedMs < hours * 3_600_000)
        return { action: "stay", why: "it has not waited long enough" };
    if (t.onlyThis)
        return { action: "stay", why: "only this executor" };
    if (t.sensitive || !t.relayOk || !t.trainOk)
        return { action: "stay", why: "private or security-restricted" };
    if ((t.moves ?? 0) >= MAX_QUOTA_MOVES)
        return { action: "stay", why: "it already moved too many times without starting" };
    const ok = failoverOrder(t, s).filter((to) => to !== "antigravity" && !rooms[to]?.needsTap && to !== t.movedFrom?.from && !t.movedFrom?.via?.includes(to) && !failoverBlock(t, to, rooms[to]));
    const to = [...ok].sort((a, b) => (rooms[b]?.left ?? 0.5) - (rooms[a]?.left ?? 0.5))[0];
    return to ? { action: "move", to } : { action: "stay", why: "no automatic executor has quota and may take it" };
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
    opus: "Claude Opus",
};
