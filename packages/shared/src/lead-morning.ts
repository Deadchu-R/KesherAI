/**
 * The lead's morning pass over the task board (Roee, 5.12): once a day, at a time he sets, the lead looks at the waiting
 * tasks and PROPOSES three kinds of change: put the order right by the work list's category order (a "high" weight on a
 * less important category, a "low" one on the most important), split a task that is too big for one run, and close a
 * task that is a duplicate of another or has waited for weeks. Nothing is done without his approval card, and what he
 * answered is remembered ({@link DecisionEntry}: a short, bounded list kept on the PC) so the same proposal is not asked
 * twice. Pure logic: no clock, no I/O and no model (the caller passes `now`), so the PC, the tests and the page agree.
 */
import { categoryRank, classifyCategory, TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";

/** The settings (Settings > Task inbox > "Morning pass"). */
export interface LeadMorningSettings {
  /** Off by default: it only proposes, but the cards are one more thing to look at. */
  on: boolean;
  /** The local time of day it runs, `HH:MM` (24 hours). */
  time: string;
}

/** The defaults: off, 07:30. */
export const LEAD_MORNING_DEFAULTS: LeadMorningSettings = { on: false, time: "07:30" };

/** Whether a text is a valid `HH:MM`. */
export function isClockTime(v: unknown): v is string {
  return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}

/** Settings with defaults filled in (a bad time falls back to the default). */
export function leadMorningSettings(raw?: Partial<LeadMorningSettings>): LeadMorningSettings {
  return { on: raw?.on === true, time: isClockTime(raw?.time) ? raw.time : LEAD_MORNING_DEFAULTS.time };
}

/** The local calendar day of a time, `YYYY-MM-DD` (the day key of "already ran today"). */
export function morningDayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Whether the pass is due: it is on, today's set time has come, and it has not run today. A PC that was off at the set
 * time runs it on its first check after (the same day only; a new day waits for its own time).
 *
 * @param s - The settings.
 * @param now - The time now (ms).
 * @param lastDay - The day key of the last pass.
 */
export function morningDue(s: LeadMorningSettings, now: number, lastDay?: string): boolean {
  if (!s.on || lastDay === morningDayKey(now)) return false;
  const d = new Date(now);
  const [h, m] = s.time.split(":").map(Number) as [number, number];
  return d.getHours() * 60 + d.getMinutes() >= h * 60 + m;
}

/** A text in both languages. */
export interface MorningText {
  he: string;
  en: string;
}

/** What approving a proposal does. */
export type MorningAction =
  /** Sets the task's priority weight (`normal` removes it). */
  | { type: "priority"; id: string; to: "high" | "normal" | "low" }
  /** Skips (closes) the task, with a note. */
  | { type: "close"; id: string; duplicateOf?: string }
  /** Asks Claude (the lead channel) to split the task into smaller ones. */
  | { type: "split"; id: string };

/** One proposal, shown as an approval card. */
export interface MorningProposal {
  /** Stable for the same proposal on another day (kind + task + target), so a remembered answer matches it. */
  id: string;
  kind: "reorder" | "split" | "close";
  action: MorningAction;
  /** The task it is about (id and short title; the title is shown, never stored in the decision memory). */
  task: { id: string; title: string };
  reason: MorningText;
  /** When it was proposed (ms). */
  at: number;
}

/** The part of a board task the pass reads (a subset of `InboxTaskView`). */
export interface MorningTask {
  id: string;
  title: string;
  goal?: string;
  status: string;
  runBy: string;
  kind?: string;
  size?: string;
  priority?: string;
  category?: TaskCategory;
  /** When it came into the queue (ms); absent on very old tasks, which are then never called stale. */
  addedAt?: number;
  /** The standing "what to research next" copy: never proposed for closing. */
  standing?: boolean;
}

/** When the pass speaks up (exported for tests and the settings text). */
export const MORNING = {
  /** A task that has waited this long is stale. */
  staleMs: 45 * 24 * 3_600_000,
  /** Title words in common (of all words) that make two tasks duplicates. */
  duplicateSimilarity: 0.8,
  /** ... and at least this many words in the shorter title (so "Fix bug" never matches). */
  duplicateMinWords: 3,
  /** A goal longer than this (characters) with no size set is too big for one run. */
  bigGoalChars: 2500,
  /** The most proposals of each kind, and in all. */
  perKind: 4,
  total: 10,
} as const;

/** The states of a task that has not started and is not in anyone's hands. */
const OPEN = new Set(["waiting", "queued", "deferred-quota"]);

/** Words of a title, lower case, letters and digits only (Hebrew too). */
function words(title: string): string[] {
  return title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
}

/** The share of words two titles have in common (of the larger set), 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let same = 0;
  for (const w of x) if (y.has(w)) same++;
  return same / Math.max(x.size, y.size);
}

const catName = (c: TaskCategory) => TASK_CATEGORY_NAMES[c];
const catOf = (t: MorningTask): TaskCategory => t.category ?? classifyCategory({ title: t.title, goal: t.goal ?? "" });

/**
 * The proposals of one morning pass, from the board alone.
 *
 * @param tasks - The board's tasks.
 * @param now - The time now (ms).
 * @param decided - Whether a proposal id was already answered (see {@link isDecided}); those are left out.
 * @returns At most {@link MORNING}.total proposals: closes first, then re-orders, then splits.
 */
export function morningProposals(tasks: readonly MorningTask[], now: number, decided: (id: string) => boolean = () => false): MorningProposal[] {
  const open = tasks.filter((t) => OPEN.has(t.status) && !t.standing);
  const mk = (kind: MorningProposal["kind"], id: string, action: MorningAction, t: MorningTask, reason: MorningText): MorningProposal => ({ id, kind, action, task: { id: t.id, title: t.title.slice(0, 90) }, reason, at: now });
  const closes: MorningProposal[] = [];
  const closed = new Set<string>();
  // Duplicates: the newer of two similar open tasks of one kind (a pair is proposed once).
  const byAge = open.slice().sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0) || a.id.localeCompare(b.id));
  for (let i = 0; i < byAge.length; i++) {
    const older = byAge[i]!;
    for (let j = i + 1; j < byAge.length; j++) {
      const newer = byAge[j]!;
      if (closed.has(newer.id) || (older.kind ?? "code") !== (newer.kind ?? "code")) continue;
      if (Math.min(words(older.title).length, words(newer.title).length) < MORNING.duplicateMinWords) continue;
      if (titleSimilarity(older.title, newer.title) < MORNING.duplicateSimilarity) continue;
      closed.add(newer.id);
      closes.push(mk("close", `close:${newer.id}:dup:${older.id}`, { type: "close", id: newer.id, duplicateOf: older.id }, newer, { he: `כפילות של משימה קיימת: "${older.title.slice(0, 60)}"`, en: `Duplicate of an existing task: "${older.title.slice(0, 60)}"` }));
    }
  }
  // Stale: waiting for weeks, never put in the queue by the owner.
  for (const t of open) {
    if (closed.has(t.id) || t.status === "queued" || t.addedAt === undefined || now - t.addedAt < MORNING.staleMs) continue;
    const days = Math.floor((now - t.addedAt) / 86_400_000);
    closed.add(t.id);
    closes.push(mk("close", `close:${t.id}:stale`, { type: "close", id: t.id }, t, { he: `מחכה ${days} ימים בלי להתחיל`, en: `Has waited ${days} days without starting` }));
  }
  // Order: inside one executor's line the most important category goes first, so a "high" weight on a less important one
  // or a "low" weight on the most important one fights the work list.
  const reorders: MorningProposal[] = [];
  const lines = new Map<string, MorningTask[]>();
  for (const t of open) if (!closed.has(t.id)) lines.set(t.runBy, [...(lines.get(t.runBy) ?? []), t]);
  for (const line of lines.values()) {
    const top = Math.min(...line.map((t) => categoryRank(catOf(t))));
    const topName = catName(catOf(line.find((t) => categoryRank(catOf(t)) === top)!));
    for (const t of line) {
      const c = catOf(t);
      const rank = categoryRank(c);
      if (t.priority === "high" && rank > top) reorders.push(mk("reorder", `reorder:${t.id}:normal`, { type: "priority", id: t.id, to: "normal" }, t, { he: `סומנה "גבוהה" אבל "${catName(c).he}" אחרי "${topName.he}" בסדר הקטגוריות`, en: `Marked "high" but "${catName(c).en}" comes after "${topName.en}" in the category order` }));
      else if (t.priority === "low" && rank === top) reorders.push(mk("reorder", `reorder:${t.id}:normal`, { type: "priority", id: t.id, to: "normal" }, t, { he: `סומנה "נמוכה" אבל "${catName(c).he}" היא הקטגוריה החשובה בתור`, en: `Marked "low" but "${catName(c).en}" is the most important category in the line` }));
    }
  }
  // Too big: marked L (or a very long goal with no size) and not a research report.
  const splits: MorningProposal[] = [];
  for (const t of open) {
    if (closed.has(t.id) || t.kind === "research") continue;
    if (t.size === "L" || (!t.size && (t.goal?.length ?? 0) > MORNING.bigGoalChars)) splits.push(mk("split", `split:${t.id}`, { type: "split", id: t.id }, t, { he: "גדולה מדי להרצה אחת: לפצל לחלקים קטנים", en: "Too big for one run: split into smaller parts" }));
  }
  const cut = (l: MorningProposal[]) => l.filter((p) => !decided(p.id)).slice(0, MORNING.perKind);
  return [...cut(closes), ...cut(reorders), ...cut(splits)].slice(0, MORNING.total);
}

/** What the owner answered. */
export type Decision = "approve" | "reject" | "later";

/** One remembered answer: the proposal's id (task ids only, never a title or a text), the answer and when. */
export interface DecisionEntry {
  key: string;
  decision: Decision;
  at: number;
}

/** How long each answer is remembered (ms), and the most entries kept. */
export const DECISION_MEMORY = {
  /** An approved proposal was acted on, so it only needs remembering briefly. */
  approveMs: 30 * 24 * 3_600_000,
  /** A rejected one stays quiet for three months. */
  rejectMs: 90 * 24 * 3_600_000,
  /** "Later" asks again the next day. */
  laterMs: 20 * 3_600_000,
  max: 200,
} as const;

const TTL: Record<Decision, number> = { approve: DECISION_MEMORY.approveMs, reject: DECISION_MEMORY.rejectMs, later: DECISION_MEMORY.laterMs };

/** Whether an entry still counts at `now`. */
export function decisionLive(e: DecisionEntry, now: number): boolean {
  return now - e.at < TTL[e.decision];
}

/** Whether a proposal was answered and the answer still holds. */
export function isDecided(memory: readonly DecisionEntry[], key: string, now: number): boolean {
  return memory.some((e) => e.key === key && decisionLive(e, now));
}

/**
 * Remembers an answer: replaces the older answer to the same proposal, drops the expired ones and keeps the newest
 * {@link DECISION_MEMORY}.max.
 *
 * @returns The new list (the input is not changed).
 */
export function remember(memory: readonly DecisionEntry[], key: string, decision: Decision, now: number): DecisionEntry[] {
  return [...memory.filter((e) => e.key !== key && decisionLive(e, now)), { key, decision, at: now }].slice(-DECISION_MEMORY.max);
}

/** Cleans a list read from a file: only well-formed entries, at most the maximum. */
export function cleanMemory(raw: unknown, now: number): DecisionEntry[] {
  if (!Array.isArray(raw)) return [];
  const ok = raw.filter((e): e is DecisionEntry => !!e && typeof e.key === "string" && e.key.length <= 120 && (e.decision === "approve" || e.decision === "reject" || e.decision === "later") && typeof e.at === "number");
  return ok.filter((e) => decisionLive(e, now)).slice(-DECISION_MEMORY.max);
}
