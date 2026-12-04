/**
 * The lead chat's live side (Roee, 2.12): task events as compact status cards, the "מה מחכה" panel and the count of
 * items that need the owner. Pure functions only: the PC sends the notifications it already sends (notify.ts), the page
 * turns them into cards here, and the panel is built from the task board's list and the waiting approvals, so the same
 * code runs on the PC, on a 390 px phone and in remote, and a typed "מה מחכה?" is answered without the model.
 */
import type { LeadEstimate, LeadEstimateWhy } from "./hub-task-chat.js";
import { sizeOfRequest } from "./lead-chat.js";
import type { ClaudeQuota } from "./claude-code.js";
import { CLAUDE_STUCK_MS } from "./claude-status.js";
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
  /** When its last run ended (ms), for the daily summary. */
  endedAt?: number;
  /** Set while a Claude Code task waits for the owner's Run tap (its details do not matter here). */
  runAsk?: unknown;
  /** When its current run started (ms), for the "stuck" card. */
  startedAt?: number;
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
  /** Why it needs the owner, for the "needs you" rows (`run`: a Claude Code task waiting for his Run tap). */
  why?: "approval" | "failed" | "run";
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

/** The lead's daily summary card (Roee, 2.12): what finished in the last day and what waits for the owner. */
export interface LeadDaily {
  /** The window it covers (ms back from `now`). */
  windowMs: number;
  /** Tasks done in the window, newest first (at most {@link DAILY_ROWS}). */
  finished: LeadRow[];
  /** How many finished in the window (all of them, also past the rows shown). */
  finishedCount: number;
  /** Tasks that ended partly done in the window. */
  partialCount: number;
  /** Tasks that failed in the window. */
  failedCount: number;
  /** What waits for the owner: failed tasks, tasks waiting for approval and Claude Code tasks waiting for his Run. */
  waits: Array<LeadRow & { why: NonNullable<LeadRow["why"]> }>;
  /** Approvals waiting in chats and self-work (shown as their own cards). */
  approvals: number;
}

/** The most rows of each list in the daily summary (the counts say the rest). */
export const DAILY_ROWS = 6;

/** The daily summary's default window: the last 24 hours (no time zone needed, the same on the PC and the phone). */
export const DAILY_WINDOW_MS = 24 * 3_600_000;

/**
 * Builds the daily summary card from the same live data as the panel (the board's light list and the approvals).
 *
 * @param tasks - The board's tasks.
 * @param approvals - The approvals waiting now.
 * @param now - The time now (ms).
 * @param windowMs - How far back "finished" looks (default 24 hours).
 */
export function buildDaily(tasks: LeadTask[], approvals: number | LeadApproval[], now: number, windowMs = DAILY_WINDOW_MS): LeadDaily {
  const from = now - windowMs;
  const ended = tasks.filter((t) => (t.endedAt ?? 0) >= from && (t.endedAt ?? 0) <= now);
  const done = ended.filter((t) => t.status === "done").sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const row = (t: LeadTask): LeadRow => ({ id: t.id, title: plainShort(t.title, 90), executor: t.runBy });
  const order = { approval: 0, run: 1, failed: 2 } as const;
  const waits = tasks
    .flatMap((t): LeadDaily["waits"] => {
      if (t.status === "needs-approval") return [{ ...row(t), why: "approval" }];
      if (t.status === "failed") return [{ ...row(t), why: "failed" }];
      if (t.runAsk && (t.status === "waiting" || t.status === "queued" || t.status === "deferred-quota")) return [{ ...row(t), why: "run" }];
      return [];
    })
    .sort((a, b) => order[a.why] - order[b.why])
    .slice(0, DAILY_ROWS);
  return {
    windowMs,
    finished: done.slice(0, DAILY_ROWS).map(row),
    finishedCount: done.length,
    partialCount: ended.filter((t) => t.status === "partial").length,
    failedCount: ended.filter((t) => t.status === "failed").length,
    waits,
    approvals: typeof approvals === "number" ? approvals : approvals.length,
  };
}

/**
 * The daily summary as a short plain answer (the typed "סיכום יומי" / "daily summary", no model).
 *
 * @param d - The summary.
 * @param he - Hebrew or English.
 * @param name - Shows an executor's id as its name.
 */
export function dailyText(d: LeadDaily, he: boolean, name: (executor: string) => string = (e) => e): string {
  const waitN = d.waits.length + d.approvals;
  const fin = d.finished.map((r) => `· ${r.title} (${name(r.executor)})`);
  const wait = d.waits.map((r) => `· ${r.title} — ${he ? { approval: "מחכה לאישור", failed: "נכשלה", run: "מחכה ל'הרץ'" }[r.why] : { approval: "needs approval", failed: "failed", run: "waits for Run" }[r.why]}`);
  return [
    he ? `ב-24 השעות האחרונות: ${d.finishedCount} הסתיימו, ${d.partialCount} חלקית, ${d.failedCount} נכשלו.` : `Last 24 hours: ${d.finishedCount} finished, ${d.partialCount} partly, ${d.failedCount} failed.`,
    ...fin,
    he ? `מחכה לך: ${waitN}${d.approvals ? ` (${d.approvals} אישורים בצ'אטים)` : ""}` : `Waiting for you: ${waitN}${d.approvals ? ` (${d.approvals} approvals in chats)` : ""}`,
    ...wait,
  ].join("\n");
}

/** A card the lead puts up by itself, asking the owner to decide (Roee, 2.12): one per stuck task, quota or release. */
export type LeadProactive =
  /** A task has run far longer than a normal run with no end: stop it, or open it to look. */
  | { kind: "stuck"; id: string; task: LeadRow; minutes: number }
  /** Claude's weekly window resets soon with much of it unused, and Claude Code tasks wait: run the next one? */
  | { kind: "quota"; id: string; used: number; resetsAt: number; waiting: number; next: LeadRow }
  /** A new KesherAI version is ready but waits for a free moment (or gave up for today): install now? */
  | { kind: "release"; id: string; since?: number; gaveUpUntil?: number; blockedBy: string[] };

/** The live data the proactive cards read (the board, Claude Code's quota reading and the update's wait). */
export interface LeadProactiveInput {
  tasks: LeadTask[];
  /** `InboxState.claude.quota` and the weekly stop line (Settings › Task inbox › Claude Code, `weekMax`). */
  claude?: { quota?: ClaudeQuota; weekMax?: number };
  /** `GET /api/updates/ready` → `wait`. */
  update?: { waitingSince?: number; gaveUpUntil?: number; blockedBy?: string[] };
  /** Cards the owner put off ("Later"): their ids. */
  dismissed?: ReadonlySet<string>;
}

/** When the proactive cards speak up (exported for tests and the design board). */
export const PROACTIVE = {
  /** A running task older than this is "stuck" (the same line the agents page uses). */
  stuckMs: CLAUDE_STUCK_MS,
  /** The weekly window counts as "expiring" this long before it resets. */
  quotaSoonMs: 24 * 3_600_000,
  /** ... and only with at least this many points left below the stop line. */
  quotaRoom: 25,
  /** An update that has waited this long gets a card. */
  releaseWaitMs: 30 * 60_000,
  /** The most "stuck" cards at once. */
  maxStuck: 3,
} as const;

/**
 * The cards the lead raises by itself, from the live data only (no model, no timer: built on each live refresh).
 * Each has a stable id, so "Later" hides it until the situation changes (a new run, a new window, a new wait).
 *
 * @param input - The live data.
 * @param now - The time now (ms).
 * @returns The cards, most urgent first: stuck tasks, then the release, then the quota.
 */
export function proactiveCards(input: LeadProactiveInput, now: number): LeadProactive[] {
  const out: LeadProactive[] = [];
  const row = (t: LeadTask): LeadRow => ({ id: t.id, title: plainShort(t.title, 90), executor: t.runBy });
  const stuck = input.tasks
    .filter((t) => t.status === "running" && t.startedAt && now - t.startedAt > PROACTIVE.stuckMs)
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    .slice(0, PROACTIVE.maxStuck);
  for (const t of stuck) out.push({ kind: "stuck", id: `stuck:${t.id}:${t.startedAt}`, task: row(t), minutes: Math.floor((now - t.startedAt!) / 60_000) });
  const u = input.update;
  if (u && (u.gaveUpUntil !== undefined || (u.waitingSince !== undefined && now - u.waitingSince >= PROACTIVE.releaseWaitMs))) {
    out.push({ kind: "release", id: `release:${u.waitingSince ?? u.gaveUpUntil}`, ...(u.waitingSince !== undefined ? { since: u.waitingSince } : {}), ...(u.gaveUpUntil !== undefined ? { gaveUpUntil: u.gaveUpUntil } : {}), blockedBy: (u.blockedBy ?? []).slice(0, 4).map((b) => plainShort(b, 40)) });
  }
  const w = input.claude?.quota?.sevenDay;
  const stop = input.claude?.weekMax ?? 85;
  const waiting = input.tasks.filter((t) => t.runBy === "claude" && (t.status === "waiting" || t.status === "deferred-quota"));
  if (w && waiting.length && w.resetsAt > now && w.resetsAt - now <= PROACTIVE.quotaSoonMs && stop - w.usedPercentage >= PROACTIVE.quotaRoom) {
    const next = waiting.slice().sort((a, b) => (a.queued ?? 1e9) - (b.queued ?? 1e9))[0]!;
    out.push({ kind: "quota", id: `quota:${w.resetsAt}`, used: Math.round(w.usedPercentage), resetsAt: w.resetsAt, waiting: waiting.length, next: row(next) });
  }
  return out.filter((c) => !input.dismissed?.has(c.id));
}

/**
 * Answers a typed "סיכום יומי" / "מה הסתיים היום" / "daily summary" from the live data, without the model.
 *
 * @param text - What the owner typed.
 * @param tasks - The board's tasks.
 * @param approvals - The approvals waiting now.
 * @param now - The time now (ms).
 * @param name - Shows an executor's id as its name.
 * @returns The answer, or undefined when the text is not a summary request.
 */
export function answerDaily(text: string, tasks: LeadTask[], approvals: number | LeadApproval[], now: number, name: (executor: string) => string = (e) => e): string | undefined {
  const t = text.trim();
  if (!/^(?:סיכום(?: יומי| היום| של היום)?|מה (?:הסתיים|נגמר|קרה) היום|daily summary|today'?s summary|summary|what finished today)\s*[?!.]*$/i.test(t)) return undefined;
  return dailyText(buildDaily(tasks, approvals, now), /[֐-׿]/.test(t), name);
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
  | { kind: "research"; title: string }
  | { kind: "research-done"; id: string; title: string; file?: string };

/** One finished research from `docs/research/INDEX.md`: its number and topic. */
export interface ResearchIndexEntry {
  id: string;
  title: string;
  /** Its report, relative to `docs/research/` (only a plain relative `.md` path is kept). */
  file?: string;
}

/**
 * Reads the research index (`docs/research/INDEX.md`: a table of `| Id | Topic | File |`) into its entries. Rows whose
 * id is not a research number (`r-…`, `c-…`, `a-…`, `gemini-…`) are skipped; the topic is cut and stripped of markup.
 *
 * @param md - The index file's text.
 * @param max - The most entries kept (the newest are at the top of the file).
 */
export function researchIndexTitles(md: string, max = 400): ResearchIndexEntry[] {
  const out: ResearchIndexEntry[] = [];
  for (const line of md.split("\n")) {
    const m = /^\|\s*([\w.-]{3,64})\s*\|\s*(.+?)\s*\|\s*\[[^\]]*\]\(([^)\s]*)\)/.exec(line);
    if (!m || !/^(?:[rca]-\d|gemini-)/i.test(m[1]!)) continue;
    const file = /^(?:[\w-]{1,40}\/)?[\w.-]{1,120}\.md$/.test(m[3]!) && !m[3]!.includes("..") ? m[3]! : undefined;
    out.push({ id: m[1]!, title: plainShort(m[2]!.replace(/…$/, ""), 120), ...(file ? { file } : {}) });
    if (out.length >= max) break;
  }
  return out;
}

/** Words every research topic has (a source or the word "research"): they do not make two topics the same. */
const RESEARCH_STOP = new Set(["gemini", "research", "מחקר", "לחקור", "תחקור", "design", "board", "לוח", "עיצוב", "antigravity", "what", "how"]);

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
 * list (done or open), a research prompt in the queue or a research already done (`docs/research/INDEX.md`), by fuzzy
 * title match (Hebrew and English). Tasks first.
 *
 * @param text - The request.
 * @param have - The board's tasks, the work list's text, the queued research titles and the research index's entries.
 * @returns The first match, or undefined when it is missing.
 */
export function findExisting(text: string, have: { tasks: ReadonlyArray<{ title: string; state: string }>; workList?: string; research?: readonly string[]; researchIndex?: readonly ResearchIndexEntry[] }): LeadExisting | undefined {
  const w = words(text);
  const ended = new Set(["done", "skipped", "declined"]);
  const task = have.tasks.find((t) => similar(w, words(t.title)));
  if (task) return { kind: ended.has(task.state) ? "done-task" : "task", title: plainShort(task.title, 80), state: task.state };
  const line = (have.workList ?? "").split("\n").find((l) => /^\s*(?:[-*]\s*)?(?:✅|⬜|\[[ x]\])/.test(l) && similar(w, words(l)));
  if (line) return { kind: /✅|\[x\]/.test(line) ? "work-done" : "work-open", line: plainShort(line.replace(/^\s*(?:[-*]\s*)?(?:✅|⬜|\[[ x]\])\s*/, ""), 90) };
  const r = (have.research ?? []).find((x) => similar(w, words(x)));
  if (r) return { kind: "research", title: plainShort(r, 80) };
  // Research already done (docs/research/INDEX.md), matched without the words every topic has.
  const rw = w.filter((x) => !RESEARCH_STOP.has(x));
  const done = (have.researchIndex ?? []).find((x) => similar(rw, words(x.title).filter((y) => !RESEARCH_STOP.has(y))));
  return done ? { kind: "research-done", id: done.id, title: plainShort(done.title, 80), ...(done.file ? { file: done.file } : {}) } : undefined;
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
    // The research's number goes first wherever its name is shown (Roee, 3.12).
    case "research-done": return he ? `כבר נחקר: ${x.id} · "${x.title}" (docs/research/${x.file ?? `${x.id}.md`}).` : `Already researched: ${x.id} · "${x.title}" (docs/research/${x.file ?? `${x.id}.md`}).`;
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
