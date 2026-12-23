/**
 * The task list as the interface reads it, made safe (2026-12-07). The task inbox crashed twice on the phone and the PC
 * ("reading 'trim'", "reading 'length'") because a row read a field the summary list leaves out (core inbox-light.ts).
 * The list also reaches the page from older PCs, through the relay (phone ↔ PC) and from task files written by hand, so
 * any field can be missing or `null`. Every page that reads `GET /api/task-inbox?fields=summary` passes the answer
 * through {@link safeInboxSummary} once: the rows then always see the shape {@link InboxTaskSummary} promises.
 */
import type { InboxStatus, InboxSummaryState, InboxTaskSummary } from "./task-inbox.js";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : d);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** The statuses the page knows; anything else is shown as it came (see the page's status chip). */
export const INBOX_STATUSES: readonly InboxStatus[] = ["waiting", "queued", "running", "needs-approval", "done", "partial", "failed", "declined", "deferred-quota", "skipped", "waiting-batch", "held"];

/** An object's own keys without the `null` values (JSON `null` is not "absent", and `?? []` defaults skip it). */
function dropNulls(o: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined) out[k] = v;
  return out;
}

/**
 * One task of the summary list with every field a row reads in the type's shape: the always-present strings filled
 * (empty when missing), `null` taken out, and the nested objects the rows open (run ask, last failure, move, order,
 * plan, chain, label) kept only when they have the parts that are read. Fields the type marks optional stay absent.
 *
 * @param raw - One task as it came (any JSON).
 * @returns The task, or undefined when it has no id (it cannot be a row).
 */
export function safeSummaryTask(raw: unknown): InboxTaskSummary | undefined {
  if (!isObj(raw)) return undefined;
  const id = str(raw.id);
  if (!id) return undefined;
  const t = dropNulls(raw);
  const executor = str(t.executor) || str(t.runBy) || "auto";
  const runBy = str(t.runBy) || (executor !== "auto" ? executor : "opus");
  const out: Obj = {
    ...t,
    id,
    title: str(t.title) || id,
    goal: str(t.goal),
    status: str(t.status) || "waiting",
    executor,
    runBy,
    from: str(t.from) || "claude",
    branch: str(t.branch),
    base: str(t.base),
    risk: str(t.risk) || "medium",
    maxMinutes: num(t.maxMinutes),
    maxFiles: num(t.maxFiles, 1),
  };
  // Lists a row maps over: an array, or nothing.
  for (const k of ["chain", "failedOn", "replaces", "allowedPaths", "forbiddenPaths"]) if (k in out && !Array.isArray(out[k])) delete out[k];
  if (Array.isArray(out.plan)) out.plan = (out.plan as unknown[]).filter(isObj).map((p) => ({ content: str(p.content), status: str(p.status) || "pending" }));
  else delete out.plan;
  if (Array.isArray(out.chain)) out.chain = (out.chain as unknown[]).filter((c) => isObj(c) && typeof c.by === "string");
  // Strings a row cuts or trims.
  for (const k of ["check", "note", "source", "model", "modelUsed", "modelFallback", "category", "workItem"]) if (k in out && typeof out[k] !== "string") delete out[k];
  // Nested objects: kept only with the parts the row reads.
  if (!isObj(out.label)) delete out.label;
  const ask = out.runAsk;
  if (isObj(ask) && typeof ask.requestId === "string") {
    const next = isObj(ask.next) ? { done: str(ask.next.done), more: num(ask.next.more) } : undefined;
    const { next: _n, ...rest } = dropNulls(ask);
    out.runAsk = { ...rest, until: num(ask.until), left: num(ask.left), at: num(ask.at), ...(next ? { next } : {}) };
  } else delete out.runAsk;
  const lf = out.lastFail;
  if (isObj(lf)) out.lastFail = { at: num(lf.at), status: str(lf.status) || "failed", note: str(lf.note) };
  else delete out.lastFail;
  const mv = out.movedFrom;
  if (!(isObj(mv) && typeof mv.from === "string")) delete out.movedFrom;
  const ord = out.order;
  if (isObj(ord) && typeof ord.rank === "number") {
    const r = ord.reason;
    // An older PC sent the reason as one string; the row reads both languages.
    const reason = typeof r === "string" ? { he: r, en: r } : isObj(r) ? { he: str(r.he), en: str(r.en) } : { he: "", en: "" };
    out.order = { rank: ord.rank, reason };
  } else delete out.order;
  const f = out.failure;
  if (!(isObj(f) && typeof f.side === "string" && typeof f.code === "string")) delete out.failure;
  if (!(isObj(out.handoff) && typeof (out.handoff as Obj).from === "string")) delete out.handoff;
  return out as unknown as InboxTaskSummary;
}

/**
 * The summary list's state with the parts the page reads always there: settings, today's count, the PC's busy line
 * and the tasks (each through {@link safeSummaryTask}). A missing or broken answer gives an empty, drawable state.
 *
 * @param raw - `GET /api/task-inbox?fields=summary` as it came (from this PC, an older one, or the relay).
 * @returns The state the page draws.
 */
export function safeInboxSummary(raw: unknown): InboxSummaryState {
  const s = isObj(raw) ? dropNulls(raw) : {};
  const settings = isObj(s.settings) ? dropNulls(s.settings) : {};
  const busy = isObj(s.busy) ? dropNulls(s.busy) : {};
  const today = isObj(s.today) ? s.today : {};
  const tasks = Array.isArray(s.tasks) ? s.tasks.map(safeSummaryTask).filter((t): t is InboxTaskSummary => !!t) : [];
  return {
    ...s,
    settings: { ...settings, enabled: settings.enabled === true, paused: settings.paused === true, dailyCap: num(settings.dailyCap), branch: str(settings.branch) },
    today: { date: str(today.date), used: num(today.used) },
    busy: { ...busy, free: busy.free !== false, reasons: Array.isArray(busy.reasons) ? busy.reasons.filter((r): r is string => typeof r === "string") : [] },
    runHere: s.runHere === true,
    tasks,
    eta: isObj(s.eta) && isObj(s.eta.tasks) && Array.isArray(s.eta.categories) ? { tasks: s.eta.tasks, categories: s.eta.categories.filter(isObj), ...(isObj(s.eta.rollup) && Array.isArray(s.eta.rollup.categories) && isObj(s.eta.rollup.total) && isObj(s.eta.rollup.pace) ? { rollup: s.eta.rollup } : {}), ...(isObj(s.eta.plan) && Array.isArray(s.eta.plan.items) && isObj(s.eta.plan.lanes) ? { plan: s.eta.plan } : {}) } : undefined,
  } as unknown as InboxSummaryState;
}
