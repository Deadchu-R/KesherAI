/**
 * The research queue on the PC (Tasks › Research › "תור למחקר"; docs/GEMINI_MCP.md, "Research agents"). The waiting
 * research prompts (made by "New research", a work-list item or anything else that asks the reader for a prompt) get a
 * queue order the owner can change, pause or remove items from; the first unpaused ones that pass the privacy scan are
 * published to the hub as the research agents' outbox (shared research-agents.ts). The hub's lease events come back
 * here, so each agent slot shows idle / working on <title> since / last submitted.
 *
 * Pure functions only; the Gemini reader (gemini-reader.ts) keeps the state in its file.
 */
import { AGENT_LIMITS, agentLetters, categoryRank, clampAgents, clampLeaseHours, type LeaseEvent, type ResearchOutbox, type TaskCategory } from "@kesher/shared";
import type { ResearchNote } from "./research-notify.js";

/** What one agent slot did last (from lease events). */
export interface AgentLog {
  lastPullAt?: number;
  lastSubmitAt?: number;
  lastTitle?: string;
}

/** The queue's state, kept in the reader's file. */
export interface QueueSaved {
  /** Agents publish only while this is on (off: an empty outbox, so every agent answers "idle"). */
  on: boolean;
  /** Agent slots in use (1–8). */
  agents: number;
  leaseHours: number;
  /** How often the agents' scheduled actions run (for the copied prompt). */
  everyHours: number;
  /** Prompt ids in the owner's order; waiting prompts not listed come after them, oldest first. */
  order: number[];
  paused: number[];
  removed: number[];
  /** Live leases, by prompt id (as text). */
  leases: Record<string, { agent: string; title: string; at: number; until: number }>;
  /** Prompt ids an agent submitted (they leave the queue at once, before the report itself is saved). */
  submitted: number[];
  log: Record<string, AgentLog>;
  /** "The queue is empty" was told (reset when something waits again). */
  emptyTold?: boolean;
}

/** A fresh queue state. */
export const QUEUE_DEFAULTS: QueueSaved = { on: false, agents: AGENT_LIMITS.agentsDefault, leaseHours: AGENT_LIMITS.leaseHoursDefault, everyHours: 2, order: [], paused: [], removed: [], leases: {}, submitted: [], log: {} };

const ids = (v: unknown, max = 500): number[] => (Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(-max) : []);

/**
 * Checks a saved (or partly saved) queue state.
 *
 * @param x - What the file held.
 * @returns A whole, valid state.
 */
export function cleanQueue(x: unknown): QueueSaved {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const leases: QueueSaved["leases"] = {};
  if (o.leases && typeof o.leases === "object") {
    for (const [k, v] of Object.entries(o.leases as Record<string, unknown>)) {
      const l = v as Record<string, unknown>;
      if (/^\d{1,9}$/.test(k) && l && typeof l.agent === "string" && typeof l.until === "number") leases[k] = { agent: l.agent.slice(0, 1), title: String(l.title ?? "").slice(0, 200), at: Number(l.at) || 0, until: l.until };
    }
  }
  const log: QueueSaved["log"] = {};
  if (o.log && typeof o.log === "object") for (const [k, v] of Object.entries(o.log as Record<string, AgentLog>)) if (/^[A-H]$/.test(k) && v && typeof v === "object") log[k] = { ...(typeof v.lastPullAt === "number" ? { lastPullAt: v.lastPullAt } : {}), ...(typeof v.lastSubmitAt === "number" ? { lastSubmitAt: v.lastSubmitAt } : {}), ...(typeof v.lastTitle === "string" ? { lastTitle: v.lastTitle.slice(0, 200) } : {}) };
  const every = Number(o.everyHours);
  return {
    on: o.on === true,
    agents: clampAgents(o.agents),
    leaseHours: clampLeaseHours(o.leaseHours),
    everyHours: Number.isFinite(every) ? Math.min(24, Math.max(1, Math.round(every))) : 2,
    order: ids(o.order),
    paused: ids(o.paused),
    removed: ids(o.removed),
    leases,
    submitted: ids(o.submitted, 200),
    log,
    ...(o.emptyTold === true ? { emptyTold: true } : {}),
  };
}

/** One waiting research prompt as the queue sees it. */
export interface WaitingPrompt {
  id: number;
  title: string;
  /** The prompt's own text (without the common ending). */
  prompt: string;
  /** Its category (task-category.ts): the queue serves topics in category order. */
  category?: TaskCategory;
}

/** Where one queue item stands. */
export type QueueItemState = "waiting" | "paused" | "working" | "held";

/**
 * The queue in order: the owner's own moves first, then the rest by category (0a → … → future), oldest first inside one. Removed and submitted prompts are left out.
 *
 * @param q - The queue state.
 * @param waiting - The waiting research prompts (not sent, not done).
 */
export function queueOrder<T extends { id: number; category?: TaskCategory }>(q: QueueSaved, waiting: readonly T[]): T[] {
  const out = new Set([...q.removed, ...q.submitted]);
  const left = waiting.filter((w) => !out.has(w.id));
  const pos = new Map(q.order.map((id, i) => [id, i]));
  // The owner's own moves first; the rest by Roee's category order (0a → … → future), oldest first inside a category.
  return [...left].sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || categoryRank(a.category) - categoryRank(b.category) || a.id - b.id);
}

/** What the owner can do to one queue item. */
export type QueueAction = "up" | "down" | "top" | "pause" | "resume" | "remove" | "restore";

/**
 * One queue action ("תור למחקר": ▲ ▼ ⤒, pause, resume, remove, restore).
 *
 * @param q - The queue state.
 * @param current - The queue now ({@link queueOrder}), for moves.
 * @param id - The prompt id.
 * @param action - What to do.
 * @returns The new state.
 */
export function queueAct(q: QueueSaved, current: readonly number[], id: number, action: QueueAction): QueueSaved {
  const without = (list: number[]) => list.filter((x) => x !== id);
  switch (action) {
    case "pause":
      return { ...q, paused: [...without(q.paused), id] };
    case "resume":
      return { ...q, paused: without(q.paused) };
    case "remove":
      return { ...q, removed: [...without(q.removed), id], paused: without(q.paused) };
    case "restore":
      return { ...q, removed: without(q.removed) };
    default: {
      const order = [...current];
      const i = order.indexOf(id);
      if (i < 0) return q;
      order.splice(i, 1);
      const to = action === "top" ? 0 : action === "up" ? Math.max(0, i - 1) : Math.min(order.length, i + 1);
      order.splice(to, 0, id);
      return { ...q, order };
    }
  }
}

/**
 * The outbox for the hub: the first unpaused, unleased-or-leased queue items whose text passes the privacy scan (at
 * most {@link AGENT_LIMITS.outboxItems}). Leased items stay in it, so the agent that holds one gets it again.
 *
 * @param q - The queue state.
 * @param queue - The queue in order ({@link queueOrder}).
 * @param ending - The common ending (output rule).
 * @param leaks - The privacy scan: true when a text holds something private (it is then held back).
 * @param rev - A new revision id.
 * @param now - Now (ms).
 * @returns The outbox, and the ids held back by the scan.
 */
export function buildOutbox(q: QueueSaved, queue: readonly WaitingPrompt[], ending: string, leaks: (text: string) => boolean, rev: string, now: number): { outbox: ResearchOutbox; held: number[] } {
  const held: number[] = [];
  const items: ResearchOutbox["items"] = [];
  if (q.on && !leaks(ending)) {
    for (const w of queue) {
      if (items.length >= AGENT_LIMITS.outboxItems) break;
      if (q.paused.includes(w.id)) continue;
      if (leaks(`${w.title}\n${w.prompt}`)) {
        held.push(w.id);
        continue;
      }
      items.push({ id: String(w.id), title: w.title.slice(0, AGENT_LIMITS.titleChars), prompt: w.prompt.slice(0, AGENT_LIMITS.promptChars) });
    }
  }
  return { outbox: { rev, at: now, agents: q.agents, leaseHours: q.leaseHours, ending: ending.slice(0, AGENT_LIMITS.endingChars), items }, held };
}

/**
 * The hub's lease events change the queue: who works on what, what was submitted, and the notes to tell (an agent
 * finished; the queue is empty, once until something waits again).
 *
 * @param q - The queue state.
 * @param events - The checked events (shared `parseLeaseEvents`).
 * @param waitingLeft - How many queue items wait, not leased, after these events (for "the queue is empty").
 * @returns The new state and the notes.
 */
export function applyLeaseEvents(q: QueueSaved, events: readonly LeaseEvent[], waitingLeft: (q: QueueSaved) => number): { queue: QueueSaved; notes: ResearchNote[] } {
  const leases = { ...q.leases };
  const log = { ...q.log };
  let submitted = [...q.submitted];
  const notes: ResearchNote[] = [];
  let sawIdle = false;
  for (const e of events) {
    const prev = log[e.agent] ?? {};
    if (e.event === "leased" && e.id && e.until) {
      for (const [k, l] of Object.entries(leases)) if (l.agent === e.agent) delete leases[k];
      leases[e.id] = { agent: e.agent, title: e.title ?? "", at: e.at, until: e.until };
      log[e.agent] = { ...prev, lastPullAt: e.at };
    } else if (e.event === "expired" && e.id) {
      if (leases[e.id]?.agent === e.agent) delete leases[e.id];
    } else if (e.event === "done" && e.id) {
      delete leases[e.id];
      const n = Number(e.id);
      if (Number.isInteger(n) && n > 0) submitted = [...submitted.filter((x) => x !== n), n].slice(-200);
      if (e.agent !== "?") log[e.agent] = { ...prev, lastSubmitAt: e.at, ...(e.title ? { lastTitle: e.title } : {}) };
      notes.push({ title: `Research agent ${e.agent} finished`, body: e.title ?? `research ${e.id}`, path: "#/task-inbox?research" });
    } else if (e.event === "idle") {
      log[e.agent] = { ...prev, lastPullAt: e.at };
      sawIdle = true;
    }
  }
  let next: QueueSaved = { ...q, leases, log, submitted };
  const left = waitingLeft(next);
  if (left > 0) next = { ...next, emptyTold: false };
  else if (sawIdle && !q.emptyTold) {
    next = { ...next, emptyTold: true };
    notes.push({ title: "Research queue is empty", body: "The research agents have nothing to do. Add a topic in Tasks › Research.", path: "#/task-inbox?research" });
  }
  return { queue: next, notes };
}

/** One agent slot as the Research tab shows it. */
export interface AgentSlot {
  agent: string;
  state: "idle" | "working";
  title?: string;
  id?: number;
  since?: number;
  until?: number;
  lastPullAt?: number;
  lastSubmitAt?: number;
  lastTitle?: string;
}

/**
 * The agent slots A… (as many as are in use): idle, or working on a prompt since a time (expired leases count as idle).
 *
 * @param q - The queue state.
 * @param now - Now (ms).
 */
export function agentSlots(q: QueueSaved, now: number): AgentSlot[] {
  return agentLetters(q.agents).map((agent) => {
    const lease = Object.entries(q.leases).find(([, l]) => l.agent === agent && l.until > now);
    const log = q.log[agent] ?? {};
    return { agent, state: lease ? "working" : "idle", ...(lease ? { id: Number(lease[0]), title: lease[1].title, since: lease[1].at, until: lease[1].until } : {}), ...log };
  });
}

/**
 * Where one queue item stands.
 *
 * @param q - The queue state.
 * @param id - The prompt id.
 * @param held - Ids the privacy scan held back.
 * @param now - Now (ms).
 */
export function itemState(q: QueueSaved, id: number, held: readonly number[], now: number): QueueItemState {
  const l = q.leases[String(id)];
  if (l && l.until > now) return "working";
  if (q.paused.includes(id)) return "paused";
  return held.includes(id) ? "held" : "waiting";
}
