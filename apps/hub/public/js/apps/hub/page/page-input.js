/**
 * What the hub page reads from outside its own code, checked once: its saved tasks and Task chat transcript (IndexedDB,
 * kv.ts), and the device list and owner state from the hub. They may come from an older copy of the page or an older
 * hub (fields missing, or values this copy does not know) or a broken write, so every field is checked here and the
 * views can trust the shape (2026-12-07 crash audit). Rows that cannot be read are dropped.
 */
import { cleanAgents, cleanOptIn, parseSealedBody } from "../../../packages/shared/src/hub-protocol.js";
import { cleanAwayNote } from "../../../packages/shared/src/device-status.js";
import { cleanTailscaleDirect } from "../../../packages/shared/src/direct-path.js";
import { inboxMetaOf } from "../../../packages/shared/src/hub-work.js";
import { parseTaskChatAnswer } from "../../../packages/shared/src/hub-task-chat.js";
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const text = (x, fallback = "") => (typeof x === "string" ? x : fallback);
const num = (x, fallback = 0) => (typeof x === "number" && Number.isFinite(x) ? x : fallback);
/** An optional string field: kept only when it is a non-empty string. */
const opt = (k, x) => (typeof x === "string" && x ? { [k]: x } : {});
const oneOf = (x, all, fallback) => (all.includes(x) ? x : fallback);
const STATUSES = ["outbox", "sent", "waiting", "waiting-run", "deferred", "running", "done", "partial", "failed", "blocked", "cancelled"];
const EXECUTORS = ["auto", "claude-cloud", "pc-local", "pc-antigravity", "pc-any"];
const ROUTES = ["pc", "claude-cloud", "wait", "none"];
const INBOX_STATES = ["waiting", "waiting-run", "running", "done", "failed", "partial", "deferred"];
/**
 * A saved inbox task's PC part, checked by the relay's own reader (the same rules as a fresh report from the PC).
 *
 * @param x - The saved `inbox` field.
 * @param status - The task's status (the report's state).
 * @returns The checked part, or undefined when it has no PC.
 */
function savedInbox(x, status) {
    if (!isObj(x) || typeof x.deviceId !== "string" || !x.deviceId)
        return undefined;
    const state = oneOf(status, INBOX_STATES, "waiting");
    const body = parseSealedBody({ ...x, type: "inbox_task", taskId: "saved-task", title: "saved", state }, "inbox_task");
    return body?.type === "inbox_task" ? inboxMetaOf(body, x.deviceId) : undefined;
}
/**
 * The tasks this page saved, each with every field it needs (a missing title shows the task id; an unknown status,
 * executor or route reads as one this page knows).
 *
 * @param x - What IndexedDB returned for `tasks`.
 * @returns The tasks that have an id.
 */
export function cleanSavedTasks(x) {
    if (!Array.isArray(x))
        return [];
    const out = [];
    for (const t of x) {
        if (!isObj(t) || typeof t.taskId !== "string" || !t.taskId)
            continue;
        const status = oneOf(t.status, STATUSES, "sent");
        const inbox = savedInbox(t.inbox, status);
        out.push({
            taskId: t.taskId,
            ...opt("envId", t.envId),
            title: text(t.title).trim() ? text(t.title) : t.taskId,
            spec: text(t.spec),
            executor: oneOf(t.executor, EXECUTORS, "auto"),
            ifOffline: t.ifOffline === "cloud" ? "cloud" : "wait",
            route: oneOf(t.route, ROUTES, "pc"),
            to: typeof t.to === "string" ? t.to : null,
            toName: text(t.toName).trim() ? text(t.toName) : "PC",
            createdAt: num(t.createdAt),
            status,
            ...opt("line", t.line),
            ...opt("link", t.link),
            ...opt("branch", t.branch),
            history: (Array.isArray(t.history) ? t.history : []).filter(isObj).map((h) => ({ t: num(h.t), he: text(h.he), en: text(h.en) })),
            ...(inbox ? { inbox } : {}),
        });
    }
    return out;
}
const PROPOSAL_STATES = ["open", "applying", "applied", "cancelled", "expired"];
/**
 * Saved actions and log rows, checked by the reader of the PC's answers (parseTaskChatAnswer): the same rules as a
 * fresh answer, so a saved row the panel cannot draw is dropped.
 */
function checked(actions, log) {
    const a = parseTaskChatAnswer({ chatId: "saved-chat", kind: "reply", proposal: { id: "saved-proposal", actions: Array.isArray(actions) ? actions : [] }, log });
    return { actions: a?.proposal?.actions ?? [], ...(a?.log ? { log: a.log } : {}) };
}
/**
 * The Task chat transcript this page saved, each message with the fields the panel reads.
 *
 * @param x - What IndexedDB returned for `taskchat`.
 * @returns The messages that have an id.
 */
export function cleanSavedChat(x) {
    if (!Array.isArray(x))
        return [];
    const out = [];
    for (const m of x) {
        if (!isObj(m) || typeof m.id !== "string" || !m.id)
            continue;
        const p = m.proposal;
        const d = m.draft;
        const g = m.getModel;
        const log = Array.isArray(m.log) ? checked([], m.log).log : undefined;
        out.push({
            id: m.id,
            who: m.who === "me" ? "me" : "pc",
            text: text(m.text),
            at: num(m.at),
            ...(m.pending === true ? { pending: true } : {}),
            ...(m.failed === true ? { failed: true } : {}),
            ...(m.onPhone === true ? { onPhone: true } : {}),
            ...(isObj(p) && typeof p.id === "string" ? { proposal: { id: p.id, actions: checked(p.actions, undefined).actions, state: oneOf(p.state, PROPOSAL_STATES, "expired"), ...opt("result", p.result), ...(p.destructive === true ? { destructive: true } : {}) } } : {}),
            ...(log ? { log } : {}),
            ...(isObj(g) && typeof g.name === "string" && g.name ? { getModel: { name: text(g.name), sizeGb: num(g.sizeGb), state: oneOf(g.state === "sending" ? "open" : g.state, ["open", "started", "dismissed"], "dismissed") } } : {}),
            ...(isObj(d) ? { draft: { text: text(d.text), actions: checked(d.actions, undefined).actions, state: oneOf(d.state, ["waiting", "sent", "dropped"], "dropped") } } : {}),
        });
    }
    return out;
}
const KINDS = ["pc", "phone", "claude-chat", "companion"];
/**
 * A device list from the hub (its `/api/state` or a `welcome` / `presence` frame), checked: an older or newer hub may
 * leave fields out or send kinds and values this page does not know. Rows without an id are dropped; an unknown kind
 * shows as a PC only when it says it is one, else as a phone.
 *
 * @param x - The list as it came.
 * @returns The devices, each with every field the views read.
 */
export function cleanPresenceList(x) {
    if (!Array.isArray(x))
        return [];
    const out = [];
    for (const d of x) {
        if (!isObj(d) || typeof d.id !== "string" || !d.id)
            continue;
        const optIn = cleanOptIn(d.optIn);
        const away = isObj(d.away) && typeof d.away.at === "string" ? { away: { at: d.away.at, note: cleanAwayNote(d.away.note) } } : {};
        const direct = cleanTailscaleDirect(d.direct);
        out.push({
            id: d.id,
            name: text(d.name).trim() ? text(d.name) : d.id,
            kind: oneOf(d.kind, KINDS, "phone"),
            publicKey: text(d.publicKey),
            online: d.online === true,
            ...opt("lastSeen", d.lastSeen),
            busy: d.busy === true,
            optIn,
            agents: cleanAgents(d.agents, optIn.reportLinks),
            ...opt("version", d.version),
            ...away,
            ...(direct ? { direct } : {}),
            ...opt("fingerprint", d.fingerprint),
        });
    }
    return out;
}
/** The connected-apps rows of the owner's state (connector.ts), checked. */
function cleanConnections(x) {
    if (!Array.isArray(x))
        return undefined;
    return x.filter(isObj).flatMap((c) => typeof c.id === "string" && c.id ? [{ id: c.id, name: text(c.name).trim() ? text(c.name) : "Claude", createdAt: num(c.createdAt), lastUsed: num(c.lastUsed), endsAt: num(c.endsAt), ...(c.audience === "hub" || c.audience === "gemini" ? { audience: c.audience } : {}) }] : []);
}
/**
 * The owner's state as the hub answered it, checked once so every tab can read it (an older hub has fewer fields).
 *
 * @param x - The parsed JSON.
 * @returns The state.
 */
export function cleanOwnerState(x) {
    const o = isObj(x) ? x : {};
    const a = isObj(o.agents) ? o.agents : undefined;
    const connections = cleanConnections(o.connections);
    return {
        devices: cleanPresenceList(o.devices).map((d) => ({ ...d, fingerprint: d.fingerprint ?? "" })),
        paused: o.paused === true,
        cloudOff: o.cloudOff === true,
        cloudReady: o.cloudReady === true,
        queued: num(o.queued),
        ...(a ? { agents: { kept: num(a.kept), writtenToday: num(a.writtenToday), freeWrites: num(a.freeWrites) } } : {}),
        ...(connections ? { connections } : {}),
        audit: (Array.isArray(o.audit) ? o.audit : []).filter(isObj).flatMap((r) => (typeof r.action === "string" && r.action ? [{ ts: num(r.ts), action: r.action, ...opt("deviceId", r.deviceId) }] : [])),
    };
}
