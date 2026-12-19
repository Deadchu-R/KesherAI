/**
 * Stuck queues (0a, Roee 19.12): tasks waiting on an executor that cannot run them now (no quota, a Run tap needed,
 * failing, a daily cap) while another eligible executor is idle. {@link detectStuckQueues} builds ONE grouped question
 * for the lead chat, the phone and the connector: which tasks, why stuck, until when, a suggested target for each.
 * Nothing moves without the owner's answer; asked tasks are not asked again within {@link STUCK_COOLDOWN_MS}.
 *
 * Pure (no I/O). Targets follow the failover's safety rules ({@link failoverBlock}: sensitive tasks never to a relay,
 * Gemini free is research only, Gemini code is low risk, small tasks only to the local model), and the local model
 * only runs {@link LOCAL_FROM}-{@link LOCAL_TO} at night. Claude is never a target.
 */
import { EXECUTOR_NAMES, FAILOVER_DEFAULTS, failoverBlock, failoverOrder, type ExecutorRoom, type FailoverSettings, type FailoverTarget, type FailoverTask } from "./quota-failover.js";
import type { InboxExecutor } from "./task-inbox.js";

/** Not asked again about the same task for this long (ms). */
export const STUCK_COOLDOWN_MS = 6 * 3_600_000;
/** The local model's first hour of the day (23:00). */
export const LOCAL_FROM = 23;
/** The local model's end hour (08:00). */
export const LOCAL_TO = 8;

type Room = Partial<Record<Exclude<InboxExecutor, "auto">, ExecutorRoom>>;

const OPEN_STATUS = ["waiting", "queued", "deferred-quota"];

/** A task as the detector needs it. */
export interface StuckInput extends FailoverTask {
  id: string;
  title: string;
}

/** A line in both languages. */
export interface StuckText {
  he: string;
  en: string;
}

/** One stuck task with its suggested target. */
export interface StuckTask {
  id: string;
  title: string;
  from: Exclude<InboxExecutor, "auto">;
  why: StuckText;
  /** When its executor is expected back (ms), if known. */
  until?: number;
  /** The suggested executor; undefined: nothing eligible and idle, the task waits. */
  target?: FailoverTarget;
}

/** The grouped question. The buttons: move all (the suggestions), choose per task, wait. */
export interface StuckQuestion {
  tasks: StuckTask[];
  text: StuckText;
  buttons: Array<{ id: "move-all" | "choose" | "wait"; he: string; en: string }>;
}

/** What {@link detectStuckQueues} found. */
export interface StuckReport {
  /** The one question, or undefined when nothing movable is stuck (or all of it was asked inside the cool-down). */
  question?: StuckQuestion;
  /** Executors that are open and idle while an eligible task waits elsewhere. */
  idle: Array<{ executor: FailoverTarget; eligible: number }>;
  /** Tasks whose executor is `claude`: Claude's own agent, which never runs by itself (claude-code does). */
  claudeOwn: string[];
}

/**
 * Whether the local model may run at this time (23:00-08:00 local).
 *
 * @param now - The time (ms).
 */
export function inLocalHours(now: number): boolean {
  const h = new Date(now).getHours();
  return h >= LOCAL_FROM || h < LOCAL_TO;
}

function whyStuck(ex: Exclude<InboxExecutor, "auto">, room: ExecutorRoom | undefined, now: number): StuckText | undefined {
  const name = EXECUTOR_NAMES[ex as FailoverTarget] ?? ex;
  if (!room) return { he: `${name} לא מוגדר`, en: `${name} is not set up` };
  if (!room.open) return { he: `${name}: ${room.reason ?? "אין מכסה"}`, en: `${name}: ${room.reason ?? "no quota"}` };
  if (room.failing) return { he: `${name} נכשל שוב ושוב`, en: `${name} keeps failing` };
  if (room.needsTap) return { he: `${name} מחכה ללחיצה על Run`, en: `${name} waits for your Run tap` };
  if (ex === "local" && !inLocalHours(now)) return { he: "המודל המקומי רץ רק 23:00-08:00", en: "the local model runs only 23:00-08:00" };
  return undefined;
}

/**
 * Finds the stuck tasks and builds the one question.
 *
 * @param tasks - The open tasks.
 * @param rooms - Each executor's room now.
 * @param o - `busy`: executors that run a task now (not idle); `asked`: when each task was last asked about (ms);
 *   `now`; `settings`: the failover order; `cooldownMs`.
 * @returns The question (if any), the idle providers and the tasks on Claude's own agent.
 */
export function detectStuckQueues(tasks: readonly StuckInput[], rooms: Room, o: { now: number; busy?: readonly string[]; asked?: Readonly<Record<string, number>>; settings?: FailoverSettings; cooldownMs?: number }): StuckReport {
  const settings = o.settings ?? FAILOVER_DEFAULTS;
  const cool = o.cooldownMs ?? STUCK_COOLDOWN_MS;
  const busy = new Set(o.busy ?? []);
  const idleOk = (ex: FailoverTarget): boolean => !!rooms[ex]?.open && !rooms[ex]?.needsTap && !busy.has(ex) && (ex !== "local" || inLocalHours(o.now));
  const targetFor = (t: StuckInput): FailoverTarget | undefined => failoverOrder(t, settings).find((ex) => ex !== t.runBy && idleOk(ex) && !failoverBlock(t, ex, rooms[ex]));
  const claudeOwn = tasks.filter((t) => t.executor === "claude" && OPEN_STATUS.includes(t.status)).map((t) => t.id);
  const stuck: StuckTask[] = [];
  for (const t of tasks) {
    if (!OPEN_STATUS.includes(t.status) || t.onlyThis) continue;
    const why = whyStuck(t.runBy, rooms[t.runBy], o.now);
    if (!why) continue;
    const last = o.asked?.[t.id];
    if (last !== undefined && o.now - last < cool) continue;
    const target = targetFor(t);
    const until = rooms[t.runBy]?.until;
    stuck.push({ id: t.id, title: t.title, from: t.runBy, why, ...(until ? { until } : {}), ...(target ? { target } : {}) });
  }
  const idle: StuckReport["idle"] = [];
  for (const ex of Object.keys(EXECUTOR_NAMES) as FailoverTarget[]) {
    if (!idleOk(ex)) continue;
    const n = tasks.filter((t) => OPEN_STATUS.includes(t.status) && t.runBy !== ex && !t.onlyThis && failoverOrder(t, settings).includes(ex) && !failoverBlock(t, ex, rooms[ex])).length;
    if (n) idle.push({ executor: ex, eligible: n });
  }
  if (!stuck.some((s) => s.target)) return { idle, claudeOwn };
  const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  const line = (s: StuckTask, he: boolean): string => {
    const until = s.until ? (he ? ` (עד ${hhmm(s.until)})` : ` (until ${hhmm(s.until)})`) : "";
    const to = s.target ? EXECUTOR_NAMES[s.target] : he ? "ממתין" : "wait";
    return `• ${s.title}: ${he ? s.why.he : s.why.en}${until} → ${to}`;
  };
  const question: StuckQuestion = {
    tasks: stuck,
    text: {
      he: `${stuck.length} משימות תקועות. להעביר לספק אחר?\n${stuck.map((s) => line(s, true)).join("\n")}`,
      en: `${stuck.length} tasks are stuck. Move them to another provider?\n${stuck.map((s) => line(s, false)).join("\n")}`,
    },
    buttons: [
      { id: "move-all", he: "העבר הכל", en: "Move all" },
      { id: "choose", he: "בחר לכל משימה", en: "Choose per task" },
      { id: "wait", he: "חכה", en: "Wait" },
    ],
  };
  return { question, idle, claudeOwn };
}

/**
 * Records that these tasks were asked about now (the cool-down's memory); old entries are dropped.
 *
 * @param asked - The memory so far (task id to ms).
 * @param q - The question just posted.
 * @param now - The time (ms).
 * @returns The new memory.
 */
export function markAsked(asked: Readonly<Record<string, number>>, q: StuckQuestion, now: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, at] of Object.entries(asked)) if (now - at < STUCK_COOLDOWN_MS) out[id] = at;
  for (const t of q.tasks) out[t.id] = now;
  return out;
}

/** One decision-log row for the owner's answer (no task text). */
export interface StuckDecisionRow {
  at: number;
  what: "stuck-move" | "stuck-wait";
  id: string;
  from: string;
  to?: FailoverTarget;
}

/**
 * The decision-log rows for an answer. `move-all` moves each task with a suggestion to it; `choose` moves those in
 * `picks` (task id to executor; the caller checks them); `wait` moves none.
 *
 * @param q - The question that was asked.
 * @param answer - The button the owner pressed.
 * @param now - The time (ms).
 * @param picks - For `choose`: the owner's pick per task.
 * @returns One row per task.
 */
export function stuckDecisions(q: StuckQuestion, answer: "move-all" | "choose" | "wait", now: number, picks: Readonly<Record<string, FailoverTarget>> = {}): StuckDecisionRow[] {
  return q.tasks.map((t): StuckDecisionRow => {
    const to = answer === "move-all" ? t.target : answer === "choose" ? picks[t.id] : undefined;
    return to ? { at: now, what: "stuck-move", id: t.id, from: t.from, to } : { at: now, what: "stuck-wait", id: t.id, from: t.from };
  });
}
