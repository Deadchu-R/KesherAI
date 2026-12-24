/**
 * The queue file's fields read back after a restart with their shape checked (the file may be edited by hand or damaged
 * in part): a part that is not well formed is left out, and nothing here throws. Every field the runner saves is kept
 * over a restart; TaskInbox.loadOnce (inbox-runner.ts) reads the rest.
 */
import { MODEL_FAMILIES, pruneLimits, type AntigravityQuota, type ChatCodeSeen, type InboxModel, type InboxState, type LimitMemory, type ModelFamily } from "@kesher/shared";
import type { ResearchTask } from "./research-tasks.js";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? (v as unknown[]).filter(isStr) : []);

/** An object's entries whose value passes, or undefined when none does. */
function record<T>(v: unknown, ok: (x: unknown, key: string) => x is T): Record<string, T> | undefined {
  if (!isObj(v)) return undefined;
  const out = Object.entries(v).filter((e): e is [string, T] => ok(e[1], e[0]));
  return out.length ? Object.fromEntries(out) : undefined;
}

const isFamily = (k: string) => (MODEL_FAMILIES as readonly string[]).includes(k);
const isResearchTask = (t: unknown): t is ResearchTask => isObj(t) && [t.key, t.title, t.body, t.source, t.who, t.size, t.status].every(isStr);
const isSeen = (s: unknown): s is ChatCodeSeen => isObj(s) && isNum(s.at) && isStr(s.event) && ["leased", "expired", "done", "idle"].includes(s.event);

/** The fields {@link restoredSaved} reads. */
export interface RestoredSaved {
  cleanup?: NonNullable<InboxState["cleanup"]>;
  geminiSent?: Record<string, string>;
  geminiSyncAt?: number;
  agQuota?: AntigravityQuota;
  agQuotaWhy?: string;
  limits?: LimitMemory;
  lastError?: string;
  models?: InboxModel[];
  modelsAt?: number;
  familyUntil?: Partial<Record<ModelFamily, number>>;
  familySure?: Partial<Record<ModelFamily, boolean>>;
  chatAgents?: Record<string, ChatCodeSeen>;
  research?: { seen: Record<string, string>; backlog: ResearchTask[]; made: string[]; at?: number };
  researchMade?: string[];
  loop?: { standingDay?: string; summaryDay?: string; summaryAt?: number; offer?: string[] };
  autoDesign?: { keys: Record<string, string>; fromTasks: string[]; mainSha?: string; at?: number };
}

/**
 * @param raw - The parsed queue file.
 * @param now - The time now (ms since epoch): limits that ended are dropped.
 * @returns The well-formed fields; an absent or damaged one has no key.
 */
export function restoredSaved(raw: unknown, now: number): RestoredSaved {
  const o: Obj = isObj(raw) ? raw : {};
  const out: RestoredSaved = {};
  const c = o.cleanup;
  if (isObj(c) && [c.at, c.removed, c.merged, c.empty, c.duplicate, c.kept].every(isNum)) out.cleanup = c as unknown as NonNullable<RestoredSaved["cleanup"]>;
  const sent = record(o.geminiSent, isStr);
  if (sent) out.geminiSent = sent;
  if (isNum(o.geminiSyncAt)) out.geminiSyncAt = o.geminiSyncAt;
  const q = o.agQuota;
  if (isObj(q) && isNum(q.at) && Array.isArray(q.models)) out.agQuota = { at: q.at, models: (q.models as unknown[]).filter((m): m is AntigravityQuota["models"][number] => isObj(m) && isStr(m.name) && isNum(m.left)) };
  if (isStr(o.agQuotaWhy)) out.agQuotaWhy = o.agQuotaWhy;
  const limits = pruneLimits(o.limits, now);
  if (Object.keys(limits).length) out.limits = limits;
  if (isStr(o.lastError)) out.lastError = o.lastError;
  if (Array.isArray(o.models)) out.models = (o.models as unknown[]).filter((m): m is InboxModel => isObj(m) && isStr(m.id) && isStr(m.name) && typeof m.available === "boolean");
  if (isNum(o.modelsAt)) out.modelsAt = o.modelsAt;
  const until = record(o.familyUntil, (x, k): x is number => isFamily(k) && isNum(x));
  if (until) out.familyUntil = until;
  const sure = record(o.familySure, (x, k): x is boolean => isFamily(k) && typeof x === "boolean");
  if (sure) out.familySure = sure;
  const agents = record(o.chatAgents, isSeen);
  if (agents) out.chatAgents = agents;
  const r = o.research;
  if (isObj(r)) out.research = { seen: record(r.seen, isStr) ?? {}, backlog: Array.isArray(r.backlog) ? (r.backlog as unknown[]).filter(isResearchTask) : [], made: strings(r.made), ...(isNum(r.at) ? { at: r.at } : {}) };
  if (Array.isArray(o.researchMade)) out.researchMade = strings(o.researchMade);
  const l = o.loop;
  if (isObj(l)) out.loop = { ...(isStr(l.standingDay) ? { standingDay: l.standingDay } : {}), ...(isStr(l.summaryDay) ? { summaryDay: l.summaryDay } : {}), ...(isNum(l.summaryAt) ? { summaryAt: l.summaryAt } : {}), ...(Array.isArray(l.offer) ? { offer: strings(l.offer) } : {}) };
  const a = o.autoDesign;
  if (isObj(a)) out.autoDesign = { keys: record(a.keys, isStr) ?? {}, fromTasks: strings(a.fromTasks), ...(isStr(a.mainSha) ? { mainSha: a.mainSha } : {}), ...(isNum(a.at) ? { at: a.at } : {}) };
  return out;
}
