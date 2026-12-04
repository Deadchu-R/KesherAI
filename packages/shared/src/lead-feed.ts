/**
 * The lead chat's live side (Roee, 2.12): task events as compact status cards, the "מה מחכה" panel and the count of
 * items that need the owner. Pure functions only: the PC sends the notifications it already sends (notify.ts), the page
 * turns them into cards here, and the panel is built from the task board's list and the waiting approvals, so the same
 * code runs on the PC, on a 390 px phone and in remote, and a typed "מה מחכה?" is answered without the model.
 */
import type { LeadEstimate, LeadEstimateWhy } from "./hub-task-chat.js";
import { sizeOfRequest } from "./lead-chat.js";
import { touchesSecurity } from "./task-inbox.js";

/** What a task event card says (its colour and icon in the page). */
export type LeadCardKind = "started" | "step" | "done" | "failed" | "partial" | "quota" | "retry" | "info";

/** One compact status card in the lead chat's stream. */
export interface LeadCard {
  /** Stable id (the note's time and title), so a repeated event is shown once. */
  id: string;
  /** When the PC sent the note (ms). */
  at: number;
  kind: LeadCardKind;
  /** The task's or event's title, short. */
  title: string;
  /** One short line (never HTML), when there is something to add. */
  detail?: string;
  /** Step N of M, when the note says so. */
  step?: { n: number; m: number };
  /** The page to open when the card is tapped. */
  path?: string;
}

/** The part of a notification the cards need (a subset of notify.ts `Note` plus its time). */
export interface LeadNote {
  title: string;
  body?: string;
  path?: string;
  at: number;
  /** A progress note's own numbers, when it has them. */
  progress?: { v: number; max: number };
}

/**
 * Turns a text from a note or an error into one short plain line: tags and entities removed (an HTML error page from a
 * provider must never reach the chat), spaces collapsed, cut at `max` characters.
 *
 * @param text - Any text.
 * @param max - The longest result, ellipsis included.
 */
export function plainShort(text: string, max = 140): string {
  const s = String(text ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…` : s;
}

const TASK_PATH = /#\/(?:task-inbox|tasks|settings\/task-inbox|lead)/i;
const FAILED = /נכשל|נכשלה|שגיאה|failed|error|could not/i;
const PARTIAL = /חלקי|חלקית|partial/i;
const QUOTA = /מכסה|quota|rate.?limit|429/i;
const RETRY = /ניסיון חוזר|שוב בתור|מנסה שוב|retry|retrying|back in the queue|re-?queued/i;
const DONE = /הסתיימ|הושלמ|בוצע|סיימ|done|finished|completed|ready for review/i;
const STARTED = /התחיל|מתחיל|התחלתי|started|starting|began/i;
const STEP = /(?:שלב|step)\s*(\d{1,3})\s*(?:\/|מתוך|of)\s*(\d{1,3})/i;

/**
 * Maps one notification to a status card, or nothing when it is not about a task (the card stream is for task events).
 * The order matters: a failure or a partial result wins over the word "done" in the same text.
 *
 * @param note - The notification the PC sent (the same source as the push notifications).
 */
export function cardOfNote(note: LeadNote): LeadCard | undefined {
  if (!note.path || !TASK_PATH.test(note.path)) return undefined;
  const text = `${note.title} ${note.body ?? ""}`;
  const m = STEP.exec(text);
  const p = note.progress && note.progress.max > 0 ? { n: note.progress.v, m: note.progress.max } : undefined;
  const step = m ? { n: Number(m[1]), m: Number(m[2]) } : p;
  const kind: LeadCardKind = FAILED.test(text) ? "failed" : PARTIAL.test(text) ? "partial" : QUOTA.test(text) ? "quota" : RETRY.test(text) ? "retry" : DONE.test(text) ? "done" : step ? "step" : STARTED.test(text) ? "started" : "info";
  const body = plainShort(note.body ?? "", 120);
  return { id: `${note.at}:${note.title.slice(0, 40)}`, at: note.at, kind, title: plainShort(note.title, 80), ...(body ? { detail: body } : {}), ...(step ? { step } : {}), path: note.path };
}

/** A task as the panel needs it (a subset of the board's `InboxTaskView`, which the light list already carries). */
export interface LeadTask {
  id: string;
  title: string;
  status: string;
  runBy: string;
  queued?: number;
  steps?: number;
  plan?: Array<{ content: string; status: string }>;
}

/** An approval waiting for the owner (a subset of `InboxApproval`). */
export interface LeadApproval {
  conversationId: string;
  requestId: string;
  kind?: string;
  title: string;
  tool: string;
  preview: string;
  at: string;
}

/** One row of the panel; tapping it opens the task. */
export interface LeadRow {
  id: string;
  title: string;
  /** The executor's id (`runBy`). */
  executor: string;
  /** The place in the executor's queue (1 = next), for a waiting task. */
  queued?: number;
  /** Step N of M for a running task. */
  step?: { n: number; m: number };
  /** Why it needs the owner, for the "needs you" rows. */
  why?: "approval" | "failed";
}

/** The "מה מחכה" panel's data. */
export interface LeadPanel {
  /** Waiting tasks per executor, the next in line first. */
  waiting: Array<{ executor: string; count: number; next: LeadRow }>;
  running: LeadRow[];
  /** Tasks that failed or wait for approval inside the board (chat approvals are counted apart). */
  needs: LeadRow[];
  /** Approvals waiting in chats and self-work. */
  approvals: number;
  /** Everything that needs the owner: approvals, tasks waiting for approval and failed tasks (the menu's badge). */
  needCount: number;
}

const stepOf = (t: LeadTask): { n: number; m: number } | undefined => {
  if (t.plan?.length) return { n: Math.min(t.plan.length, t.plan.filter((x) => x.status === "completed" || x.status === "done").length + 1), m: t.plan.length };
  return undefined;
};

/**
 * Builds the panel from the board's list and the waiting approvals.
 *
 * @param tasks - The board's tasks (the light list is enough).
 * @param approvals - The approvals waiting now (`GET /api/approvals`).
 */
export function buildPanel(tasks: LeadTask[], approvals: number | LeadApproval[]): LeadPanel {
  const row = (t: LeadTask, why?: LeadRow["why"]): LeadRow => {
    const step = t.status === "running" ? stepOf(t) : undefined;
    return { id: t.id, title: plainShort(t.title, 90), executor: t.runBy, ...(t.queued ? { queued: t.queued } : {}), ...(step ? { step } : {}), ...(why ? { why } : {}) };
  };
  const by = new Map<string, LeadRow[]>();
  for (const t of tasks) if (t.status === "waiting" || t.status === "queued") by.set(t.runBy, [...(by.get(t.runBy) ?? []), row(t)]);
  const waiting = [...by.entries()]
    .map(([executor, rows]) => ({ executor, count: rows.length, next: rows.slice().sort((a, b) => (a.queued ?? 1e9) - (b.queued ?? 1e9))[0]! }))
    .sort((a, b) => b.count - a.count);
  const needs = tasks.filter((t) => t.status === "failed" || t.status === "needs-approval").map((t) => row(t, t.status === "failed" ? "failed" : "approval"));
  const n = typeof approvals === "number" ? approvals : approvals.length;
  return { waiting, running: tasks.filter((t) => t.status === "running").map((t) => row(t)), needs, approvals: n, needCount: n + needs.length };
}

/**
 * Answers "מה מחכה?" and "איפה עומדת משימה X" from the panel, without the model.
 *
 * @param text - What the owner typed.
 * @param panel - The panel now.
 * @param tasks - The board's tasks (for "where is task X").
 * @param name - Shows an executor's id as its name.
 * @returns The answer, or undefined when the text is not about this (the normal routing goes on).
 */
export function answerWaiting(text: string, panel: LeadPanel, tasks: LeadTask[], name: (executor: string) => string = (e) => e): string | undefined {
  const t = text.trim();
  const he = /[֐-׿]/.test(t);
  const where = /^(?:איפה עומדת|איפה (?:המשימה|משימה)|מה קורה עם|מה מצב(?: המשימה)?|where(?:'s| is| does)|what'?s the status of|status of)\s+(?:the\s+)?(?:task\s+|משימה\s+)?(.{2,80}?)[?!.]*$/i.exec(t);
  if (where) {
    const q = where[1]!.toLowerCase();
    const hit = tasks.find((x) => x.id.toLowerCase() === q) ?? tasks.find((x) => x.title.toLowerCase().includes(q));
    if (!hit) return he ? "לא מצאתי משימה כזאת בלוח." : "I did not find such a task on the board.";
    const st = hit.status === "waiting" || hit.status === "queued" ? (he ? `מחכה ב-${name(hit.runBy)}${hit.queued ? `, מקום ${hit.queued} בתור` : ""}` : `waiting at ${name(hit.runBy)}${hit.queued ? `, place ${hit.queued}` : ""}`) : hit.status === "running" ? (stepOf(hit) ? (he ? `רצה ב-${name(hit.runBy)}, שלב ${stepOf(hit)!.n}/${stepOf(hit)!.m}` : `running at ${name(hit.runBy)}, step ${stepOf(hit)!.n}/${stepOf(hit)!.m}`) : he ? `רצה ב-${name(hit.runBy)}` : `running at ${name(hit.runBy)}`) : hit.status;
    return `${plainShort(hit.title, 80)}: ${st}`;
  }
  if (!/^(?:מה מחכה|מי מחכה|מה ממתין|what'?s waiting|what is waiting|what needs me|מה צריך ממני)\s*[?!.]*$/i.test(t)) return undefined;
  const lines: string[] = [];
  const w = panel.waiting.reduce((a, x) => a + x.count, 0);
  lines.push(he ? `מחכות: ${w}${panel.waiting.length ? ` (${panel.waiting.map((x) => `${name(x.executor)} ${x.count}`).join(", ")}); הבאה: ${panel.waiting[0]!.next.title}` : ""}` : `Waiting: ${w}${panel.waiting.length ? ` (${panel.waiting.map((x) => `${name(x.executor)} ${x.count}`).join(", ")}); next: ${panel.waiting[0]!.next.title}` : ""}`);
  lines.push(he ? `רצות: ${panel.running.length}${panel.running.map((r) => ` · ${r.title}${r.step ? ` ${r.step.n}/${r.step.m}` : ""}`).join("")}` : `Running: ${panel.running.length}${panel.running.map((r) => ` · ${r.title}${r.step ? ` ${r.step.n}/${r.step.m}` : ""}`).join("")}`);
  lines.push(he ? `צריכות אותך: ${panel.needCount}` : `Need you: ${panel.needCount}`);
  return lines.join("\n");
}

/** What a request may already be (the lead chat's "check before add"). */
export type LeadExisting =
  | { kind: "task"; title: string; state: string }
  | { kind: "done-task"; title: string; state: string }
  | { kind: "work-done"; line: string }
  | { kind: "work-open"; line: string }
  | { kind: "research"; title: string };

const STOP = new Set(["the", "and", "for", "with", "add", "make", "build", "fix", "של", "את", "עם", "על", "תוסיף", "הוסף", "תבנה", "בנה", "תקן", "תתקן", "משימה", "task"]);
const words = (s: string): string[] => [...new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.filter((w) => !STOP.has(w)) ?? [])];

/** Whether two titles are about the same thing: at least 2 shared words (1 for a one-word title) and 60% of the shorter one. */
function similar(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const set = new Set(b);
  const shared = a.filter((w) => set.has(w)).length;
  return shared >= Math.min(2, a.length, b.length) && shared / Math.min(a.length, b.length) >= 0.6;
}

/**
 * Looks for what a new request already is before it is added: a task on the board (open, or ended), a line of the work
 * list (done or open) or a research prompt in the queue, by fuzzy title match (Hebrew and English). Tasks first.
 *
 * @param text - The request.
 * @param have - The board's tasks, the work list's text and the research titles.
 * @returns The first match, or undefined when it is missing.
 */
export function findExisting(text: string, have: { tasks: ReadonlyArray<{ title: string; state: string }>; workList?: string; research?: readonly string[] }): LeadExisting | undefined {
  const w = words(text);
  const ended = new Set(["done", "skipped", "declined"]);
  const task = have.tasks.find((t) => similar(w, words(t.title)));
  if (task) return { kind: ended.has(task.state) ? "done-task" : "task", title: plainShort(task.title, 80), state: task.state };
  const line = (have.workList ?? "").split("\n").find((l) => /^\s*(?:[-*]\s*)?(?:✅|⬜|\[[ x]\])/.test(l) && similar(w, words(l)));
  if (line) return { kind: /✅|\[x\]/.test(line) ? "work-done" : "work-open", line: plainShort(line.replace(/^\s*(?:[-*]\s*)?(?:✅|⬜|\[[ x]\])\s*/, ""), 90) };
  const r = (have.research ?? []).find((x) => similar(w, words(x)));
  return r ? { kind: "research", title: plainShort(r, 80) } : undefined;
}

/**
 * The lead chat's words for a match.
 *
 * @param x - What {@link findExisting} found.
 * @param he - Answer in Hebrew.
 */
export function existingText(x: LeadExisting, he: boolean): string {
  switch (x.kind) {
    case "task": return he ? `כבר קיים: "${x.title}" (${x.state}). לא הוספתי כפילות.` : `Already exists: "${x.title}" (${x.state}). I did not add a duplicate.`;
    case "done-task": return he ? `כבר עשינו: "${x.title}" (${x.state}).` : `Already done: "${x.title}" (${x.state}).`;
    case "work-done": return he ? `כבר עשינו ברשימת העבודה: ${x.line}` : `Already done in the work list: ${x.line}`;
    case "work-open": return he ? `כבר קיים ברשימת העבודה: ${x.line}` : `Already on the work list: ${x.line}`;
    case "research": return he ? `כבר קיים מחקר בתור: "${x.title}".` : `A research prompt is already queued: "${x.title}".`;
  }
}

/** Words of a fault report: something is broken now, so the request matters. */
const DEFECT = /\b(?:bug|crash\w*|broken|breaks?|fails?|failing|regression|error|hang\w*)\b|שבור|קורס|קריסה|תקלה|באג|נכשל|לא עובד/i;

/**
 * The lead's guess on one proposal, from the live board and the work list (no model, Roee 2.12: "important new task
 * or noise"): the size (S/M/L) and whether it matters now, with the rule that decided (`why`, a key the card words).
 * The order of the rules: security, a fault, big work, something that touches a failed or stuck board task, an open
 * work-list line, then small (noise) or simply new (noise).
 *
 * @param text - The request.
 * @param kind - The route: code requests are sized from their words; research and design are at least M.
 * @param have - The board's tasks (title and state) and the work list's text.
 */
export function leadEstimate(text: string, kind: "code" | "research" | "design", have: { tasks: ReadonlyArray<{ title: string; state: string }>; workList?: string }): LeadEstimate {
  const raw = sizeOfRequest(text);
  const size: LeadEstimate["size"] = kind === "code" ? raw : raw === "S" ? "S" : raw === "L" ? "L" : "M";
  const make = (priority: LeadEstimate["priority"], why: LeadEstimateWhy): LeadEstimate => ({ size, priority, why });
  if (touchesSecurity({ title: text })) return make("important", "security");
  if (DEFECT.test(text)) return make("important", "defect");
  if (size === "L") return make("important", "big");
  const w = words(text);
  const stuck = new Set(["failed", "partial", "deferred-quota", "needs-approval"]);
  if (have.tasks.some((t) => stuck.has(t.state) && shares(w, words(t.title)))) return make("important", "board");
  const open = (have.workList ?? "").split("\n").some((l) => /^\s*(?:[-*]\s*)?(?:⬜|\[ \])/.test(l) && shares(w, words(l)));
  if (open) return make("important", "work-list");
  return size === "S" ? make("noise", "small") : make("noise", "new");
}

/** Whether two word lists share at least two words (one for a one-word text). */
function shares(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  const set = new Set(b);
  return a.filter((x) => set.has(x)).length >= Math.min(2, a.length, b.length);
}
