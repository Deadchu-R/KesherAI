/**
 * Puts another writer's changes of the task inbox's queue into the runner's live copy (docs/KESHERD.md, "The task
 * inbox"). Three versions: `base` (the file as this process last read or wrote it), `theirs` (the file now) and the
 * live object. A change only one side made is kept. The live objects are changed in place, because a run holds its task
 * across long waits.
 */
import { isDeepStrictEqual } from "node:util";

type Obj = Record<string, unknown>;

/** What a merge did. */
export interface QueueMerge {
  /** Something of one side is not in the result: the caller keeps a copy of both sides. */
  lost: boolean;
  /** The ids of the tasks that are now exactly as the other writer has them. */
  taken: string[];
}

/** A task's fields that say where its run stands: they change together, so they are never mixed from two writers. */
const RUN_STATE = ["status", "note", "startedAt", "endedAt", "runAsk", "pending", "resultWritten", "queuedByUser", "unqueued", "byItself", "cutOff", "runBy", "branch", "summary", "diff", "checks"];

/** Counts of a day: what both writers added is added up. */
const COUNTS = new Set(["used", "tokens", "cacheRead"]);

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const same = isDeepStrictEqual;
const json = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** Sets a key, or removes it for undefined. */
function put(o: Obj, key: string, value: unknown): void {
  if (value === undefined) delete o[key];
  else o[key] = value;
}

/** Makes `live` hold `next`, keeping the object (or array) itself when both are one. */
function adopt(live: unknown, next: unknown): unknown {
  if (Array.isArray(live) && Array.isArray(next)) {
    live.splice(0, live.length, ...(next as unknown[]));
    return live;
  }
  if (!isObj(live) || !isObj(next)) return next;
  for (const key of Object.keys(live)) if (!(key in next)) delete live[key];
  for (const [key, value] of Object.entries(next)) live[key] = adopt(live[key], value);
  return live;
}

/** A day's counter, `{ date, used }`, changed by both: the later day; on one day, both writers' additions. */
function mergeCounter(live: Obj, mine: Obj, base: unknown, theirs: Obj, r: QueueMerge): Obj {
  const date = String(mine.date);
  if (date !== theirs.date) return (date > String(theirs.date) ? live : adopt(live, theirs)) as Obj;
  const was = isObj(base) && base.date === date ? base : {};
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    if (COUNTS.has(key)) put(live, key, Number(mine[key] ?? 0) + Number(theirs[key] ?? 0) - Number(was[key] ?? 0));
    else put(live, key, merge(live[key], mine[key], was[key], theirs[key], key, r));
  }
  return live;
}

/** One value: `live` is what memory holds and `mine` its JSON form. Returns what memory should hold. */
function merge(live: unknown, mine: unknown, base: unknown, theirs: unknown, key: string, r: QueueMerge): unknown {
  if (same(theirs, base)) return live;
  if (same(mine, base)) return adopt(live, theirs);
  // Both changed it, perhaps to the same text: two counts of 3 that both went to 4 are 5.
  if (isObj(mine) && isObj(theirs) && typeof mine.date === "string" && typeof theirs.date === "string" && "used" in mine) return mergeCounter(live as Obj, mine, base, theirs, r);
  if (same(mine, theirs)) return live;
  // A change wins over a removal.
  if (mine === undefined) return theirs;
  if (theirs === undefined) return live;
  if (Array.isArray(live) && Array.isArray(mine) && Array.isArray(theirs)) {
    const was = Array.isArray(base) ? (base as unknown[]) : [];
    const has = (list: unknown[], x: unknown) => list.some((y) => same(x, y));
    const keep = (live as unknown[]).filter((_, i) => !has(was, mine[i]) || has(theirs as unknown[], mine[i]));
    const added = (theirs as unknown[]).filter((x) => !has(was, x) && !has(mine as unknown[], x));
    live.splice(0, live.length, ...keep, ...added);
    return live;
  }
  if (isObj(live) && isObj(mine) && isObj(theirs)) {
    const was = isObj(base) ? base : {};
    // Ids of one day: the later day, then the higher number, so no id is given twice.
    if (key === "idSeq") return `${String(theirs.day)}${String(theirs.n).padStart(9, "0")}` > `${String(mine.day)}${String(mine.n).padStart(9, "0")}` ? adopt(live, theirs) : live;
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) put(live, k, merge(live[k], mine[k], was[k], theirs[k], /until/i.test(key) ? key : k, r));
    return live;
  }
  // Times only go forward: a limit's end, the last fetch, a change's time.
  if (typeof mine === "number" && typeof theirs === "number" && (/until/i.test(key) || /At$/.test(key) || key === "lastFetch")) return Math.max(mine, theirs);
  r.lost = true;
  return live;
}

/** One task that all three have. */
function mergeTask(live: Obj, mine: Obj, base: Obj, theirs: Obj, r: QueueMerge): void {
  if (same(theirs, base)) return;
  const changed = (side: Obj) => RUN_STATE.some((k) => !same(side[k], base[k]));
  const mineRan = changed(mine);
  const theirsRan = changed(theirs);
  // The side that moved the task (its status) wins over one that only touched a note.
  const takeState = theirsRan && (!mineRan || (theirs.status !== base.status && mine.status === base.status));
  if (mineRan && theirsRan && RUN_STATE.some((k) => !same(mine[k], theirs[k]))) r.lost = true;
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    if (RUN_STATE.includes(key)) {
      if (takeState) put(live, key, theirs[key]);
    } else put(live, key, merge(live[key], mine[key], base[key], theirs[key], key, r));
  }
}

const byId = (tasks: Obj[]) => new Map(tasks.map((t) => [String(t.id), t]));
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).filter(isObj) : []);

/** The queue itself, by task id. */
function mergeTasks(live: Obj[], mine: Obj[], base: Obj[], theirs: Obj[], r: QueueMerge): void {
  const was = byId(base);
  const now = byId(theirs);
  const had = byId(mine);
  const next: Obj[] = [];
  live.forEach((task, i) => {
    const m = mine[i]!;
    const id = String(m.id);
    const b = was.get(id);
    const t = now.get(id);
    if (!t && b) {
      // Removed by the other writer. A run going on here stays; anything else goes, with a copy kept.
      if (task.status === "running" || task.status === "needs-approval") next.push(task);
      else r.lost = true;
      return;
    }
    if (t && !b) {
      // Both made a task with this id: one queue cannot hold both.
      if (!same(m, t)) r.lost = true;
    } else if (t && b) mergeTask(task, m, b, t, r);
    if (t && same(json(task), t)) r.taken.push(id);
    next.push(task);
  });
  // Removed here and changed there: it stays removed, with a copy kept.
  for (const [id, b] of was) if (!had.has(id) && now.has(id) && !same(now.get(id), b)) r.lost = true;
  // The other writer's new tasks, each after the task it follows there.
  let after = -1;
  for (const t of theirs) {
    const id = String(t.id);
    const at = next.findIndex((x) => x.id === id);
    if (at >= 0) after = at;
    else if (!was.has(id) && !had.has(id)) {
      next.splice(++after, 0, json(t));
      r.taken.push(id);
    }
  }
  live.splice(0, live.length, ...next);
}

/**
 * Puts the changes from `base` to `theirs` into `live`.
 *
 * @param live - The queue in memory, with a `tasks` list; changed in place.
 * @param base - The queue as this process last read or wrote it (parsed).
 * @param theirs - The queue in the file now (parsed).
 * @returns Whether something could not be kept, and which tasks were taken over.
 */
export function mergeQueue(live: object, base: object, theirs: object): QueueMerge {
  const r: QueueMerge = { lost: false, taken: [] };
  const o = live as Obj;
  const mine = json(o);
  const was = base as Obj;
  const now = theirs as Obj;
  for (const key of new Set([...Object.keys(mine), ...Object.keys(now)])) {
    if (key !== "tasks") put(o, key, merge(o[key], mine[key], was[key], now[key], key, r));
  }
  const tasks = (o.tasks ??= []) as Obj[];
  mergeTasks(tasks, list(mine.tasks), list(was.tasks), list(now.tasks), r);
  return r;
}
