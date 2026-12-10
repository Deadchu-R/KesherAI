/**
 * The lead chat "🧭 שיחת ניהול" (Roee, 1.12): a chat that knows the project's context (HANDOFF, the work list, the
 * standing rules, the task board, the research queue, the quotas, the last releases) and sends each request to whoever
 * should do it. Three plain, model-free parts live here so the PC, the phone's draft and the tests share one copy:
 *
 * 1. {@link classifyLead}: which kind of request a message is (the router's table).
 * 2. {@link buildLeadContext}: the small context pack (hard size cap) and the slice each route needs.
 * 3. {@link pickCodeExecutor} and {@link claudeGuard}: who a code request goes to, and when Claude Code must stop.
 *
 * Nothing here reads a file or calls a model; the PC (core/lead-chat.ts) gathers the inputs and turns a route into a
 * proposal the owner confirms (and can undo) like any other task-chat change.
 */
import { claudeQuotaBlock, type ClaudeQuota } from "./claude-code.js";
import { shortTitle, type ChatBoardTask, type TaskChatExecutor } from "./hub-task-chat.js";
import type { ResearchIndexEntry } from "./lead-feed.js";
import { parseIntent, type QuotaLine } from "./task-chat-intent.js";
import { touchesSecurity } from "./task-inbox.js";
import { parseWorkList } from "./work-list.js";

/** Limits of the lead chat. */
export const LEAD_LIMITS = {
  /** The whole context pack, in characters (a few KB: the small model's window is short). */
  contextChars: 3600,
  /** The slice one route passes to a worker. */
  sliceChars: 1500,
  /** Claude Code stops for the lead chat at this share of the weekly window (percent). */
  claudeWeekStopPct: 95,
  /** A design task's title, as the design doc's boards allow. */
  designTitleChars: 160,
  /** How long a built pack is reused before the inputs are read again (ms). */
  packTtlMs: 20_000,
} as const;

/** What kind of request a message is. */
export type LeadRoute =
  /** The Companion: open, update or repair KesherAI. */
  | "companion"
  /** Research: a Gemini research prompt in the category-ordered queue. */
  | "research"
  /** A screen design: a design task for the Designs tab. */
  | "design"
  /** Code work: a task for the right executor. */
  | "code"
  /** Where the project stands, from the context pack. */
  | "status"
  /** What is next in line, from the context pack. */
  | "next"
  /** Task board actions and the board's own questions (the task chat's rules and small model). */
  | "tasks"
  /** A question about the project, answered from the context pack. */
  | "ask";

/** A Companion command the lead chat may ask for (the Companion allows only its own list). */
export type LeadCompanionCommand = "open" | "update" | "repair" | "restart" | "stop" | "status";

const COMPANION = /(?:^|\s)(?:פתח|תפתח|הפעל|תפעיל|עדכן|תעדכן|תקן|תתקן|סגור|תסגור|open|start|launch|update|repair|fix|restart|stop|close)\s+(?:את\s+|the\s+)?(?:kesher\s*ai|kesher|קשר\s*אי|קשר|ה?קומפניון|companion)(?:\s|$|[?!.])/iu;
const RESEARCH = /^(?:תחקור|חקור|מחקר|תעשה מחקר|הוסף מחקר|תוסיף מחקר|research|investigate|look into|find out how)(?![\p{L}\p{N}])/iu;
const DESIGN = /^(?:עצב|תעצב|עיצוב|תכנן מסך|design|mock-?up|redesign)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:mock-?up|design board)(?![\p{L}\p{N}])|מוקאפ|לוח עיצוב/iu;
const NEXT = /מה (?:הבא|הלאה|הדבר הבא|בתור)|הבא בתור|what'?s next|what next|next up|next in line/iu;
const STATUS = /^(?:מה המצב|איפה אנחנו|סטטוס|סיכום|מה קורה|status|where are we|what'?s the state|project status)(?![\p{L}\p{N}])/iu;
const CODE = /^(?:תקן|תתקן|בנה|תבנה|תממש|מימוש|תוסיף|הוסף|שפר|תשפר|פתור|כתוב|implement|build|fix|add|refactor|rewrite|migrate|improve|make|change|update the|write)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:באג|bug|פיצ'?ר|feature|refactor|endpoint|component|קומפוננט)(?![\p{L}\p{N}])/iu;
const QUESTION = /\?\s*$|^(?:מה|מי|מתי|איפה|למה|כמה|איזה|האם|איך|what|who|when|where|why|how|which|is|are|does|do)(?![\p{L}\p{N}])/iu;
/** A message about the task board itself: those stay with the task chat. */
const BOARD_WORDS = /משימ|\btasks?\b|\bboard\b|לוח|תור|\bqueue\b|מכס|quota|תקוע|stuck|כפיל|duplicate|קטגור|categor|undo|בטל|היסטוריה/iu;

/**
 * Which kind of request a message is. First match wins: the Companion, research, design, the task board's own sentences
 * (the same rules the task chat reads without the model), status and what is next, code work, then a question.
 *
 * @param text - The owner's message.
 * @returns The route; `tasks` when nothing else fits (the task chat's small model then proposes).
 */
export function classifyLead(text: string): LeadRoute {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return "tasks";
  if (COMPANION.test(` ${t} `)) return "companion";
  if (RESEARCH.test(t)) return "research";
  if (DESIGN.test(t) && !/משימ|\btasks?\b/i.test(t)) return "design";
  // "What is the status of the categories": the category list with its counts (Roee, 10.12), not the task chat's one-line list of names.
  if (/קטגור|categor/i.test(t) && /סטטוס|מצב|status|איפה|where|התקדמות|progress|עומד|how far/i.test(t)) return "next";
  if (NEXT.test(t) && !/משימ|\btasks?\b/i.test(t)) return "next";
  if (STATUS.test(t)) return "status";
  // The task chat's own instant sentences ("add a task", "move X to the top", "what waits for me", "undo").
  if (parseIntent(t, [], 0) !== undefined) return "tasks";
  if (/(?:פצל|split|מיין|sort|דלג|skip|assign|תן את|give)\b/i.test(t) || BOARD_WORDS.test(t)) return "tasks";
  if (CODE.test(t)) return "code";
  if (QUESTION.test(t)) return "ask";
  return "tasks";
}

/**
 * The Companion command a message asks for.
 *
 * @param text - A message routed to `companion`.
 * @returns The command, or undefined when the verb is not one the lead chat passes on.
 */
export function companionCommandOf(text: string): LeadCompanionCommand | undefined {
  if (/עדכן|תעדכן|\bupdate\b/i.test(text)) return "update";
  if (/תקן|תתקן|\brepair\b|\bfix\b/i.test(text)) return "repair";
  if (/הפעל מחדש|תפעיל מחדש|\brestart\b/i.test(text)) return "restart";
  if (/סגור|תסגור|\bstop\b|\bclose\b/i.test(text)) return "stop";
  if (/פתח|תפתח|הפעל|תפעיל|\bopen\b|\bstart\b|\blaunch\b/i.test(text)) return "open";
  return undefined;
}

/** Words that make a request big or architectural: Claude Code's work. */
const BIG = /\barchitect\w*|ארכיטקטור|\bredesign the (?:core|engine|server)\b|\bmigrat\w+|\brewrite\b|מיגרציה|כתיבה מחדש|\bacross (?:the )?(?:whole )?(?:repo|app|packages)\b|בכל הפרויקט|בכל הקוד/i;
/** Words that make a request small. */
const SMALL = /\btypo\b|\brename\b|\bcolou?r\b|\btext\b|\blabel\b|\btooltip\b|שגיאת כתיב|צבע|טקסט|כפתור|תווית/i;

/** A rough size of a code request from its words and length: S small, M ordinary, L big or architectural. */
export function sizeOfRequest(text: string): "S" | "M" | "L" {
  if (BIG.test(text) || touchesSecurity({ title: text })) return "L";
  if (SMALL.test(text) && text.length < 140) return "S";
  return text.length > 400 ? "L" : "M";
}

/** Who a code request goes to, and why (a short English note the card shows next to the executor). */
export interface CodePick {
  executor: TaskChatExecutor;
  size: "S" | "M" | "L";
  /** Claude Code: runs only after the owner's Run, and only under {@link claudeGuard}. */
  claude: boolean;
  why: string;
}

/**
 * The executor for a code request: Claude Code (the owner's subscription) for L, architecture and security work;
 * the free or flat-plan executors for S and M work that has nothing private in it (Gemini code for M, the local model
 * for S, OpenCode when the message names it). An executor the owner names in the sentence wins, except that a
 * security request never goes to a free or relay provider.
 *
 * @param text - The request.
 */
export function pickCodeExecutor(text: string): CodePick {
  const size = sizeOfRequest(text);
  const secure = touchesSecurity({ title: text });
  const named = /\bopencode\b/i.test(text) ? "opencode" : /gemini[\s-]*code|ג'?מיני קוד/i.test(text) ? "gemini-code" : /\blocal\b|מקומי/i.test(text) ? "local" : /claude|קלוד/i.test(text) ? "claude" : undefined;
  if (secure || size === "L" || named === "claude") return { executor: "claude", size: secure ? "L" : size, claude: true, why: secure ? "security work stays with Claude Code" : "big or architectural work" };
  if (named) return { executor: named, size, claude: false, why: "named by you" };
  if (size === "S") return { executor: "local", size, claude: false, why: "small, nothing private" };
  return { executor: "gemini-code", size, claude: false, why: "ordinary code task, nothing private" };
}

/**
 * Whether Claude Code may take a request for the lead chat now.
 *
 * @param q - The last usage Claude Code reported (undefined: not known, so allowed; the inbox's own guard still applies).
 * @param now - The clock (ms).
 * @returns `ok`, or the weekly or five-hour window that blocks, its percent and its reset.
 */
export function claudeGuard(q: ClaudeQuota | undefined, now: number): { ok: true } | { ok: false; window: "five_hour" | "seven_day"; used: number; until: number } {
  const b = claudeQuotaBlock(q, { fiveHourMax: 100, weekMax: LEAD_LIMITS.claudeWeekStopPct }, now);
  return b ? { ok: false, ...b } : { ok: true };
}

/** What the PC gathers for the context pack. Any part may be missing (a PC without the repo, an empty board). */
export interface LeadContextInput {
  /** `docs/HANDOFF.md`. */
  handoff?: string;
  /** `docs/WORK_LIST.md`. */
  workList?: string;
  /** The task board. */
  tasks: readonly ChatBoardTask[];
  /** Research prompts waiting for Gemini, in the queue's order (titles). */
  research?: readonly string[];
  /** Research already done (`docs/research/INDEX.md`, read by `researchIndexTitles`): only for the duplicate check. */
  researchIndex?: readonly ResearchIndexEntry[];
  /** The providers' room. */
  quotas?: readonly QuotaLine[];
}

/** The built pack: the text and its parts, so a route can take only the slice it needs. */
export interface LeadContext {
  text: string;
  parts: { state: string; rules: string; work: string; board: string; research: string; quotas: string; releases: string };
}

/** The first `n` characters of a section's body in markdown (a heading's text up to the next heading of the same or higher level). */
function section(md: string, heading: RegExp): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && heading.test(l));
  if (start < 0) return "";
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(l)) break;
    if (l.trim()) out.push(l.trim());
  }
  return out.join(" ").replace(/[`*_]/g, "");
}

/** Standing rules: the first sentence of each "Standing rule" section of the HANDOFF. */
function standingRules(handoff: string): string[] {
  const out: string[] = [];
  for (const m of handoff.matchAll(/^#{1,6}\s+(Standing rule[^\n]*)\n+([^\n]+)/gim)) out.push(`${shortTitle(m[1]!.replace(/^Standing rule\s*/i, "").replace(/[()]/g, ""), 50)}: ${shortTitle(m[2]!.replace(/[`*_]/g, ""), 110)}`);
  return out.slice(0, 5);
}

/** The latest releases named in the HANDOFF ("Released 0.6.546 (…) and 0.6.547 (…)"). */
function lastReleases(handoff: string): string {
  const m = /Released\s+([^\n]{10,260})/i.exec(handoff);
  return m ? shortTitle(m[1]!.replace(/[`*_]/g, ""), 200) : "";
}

/**
 * The work list as one line per category: the ✅/⬜ counts and the first item still to do (categories with the most open
 * items first, at most eight).
 */
function workLine(md: string): string {
  const by = new Map<string, { done: number; open: number; next?: string }>();
  for (const it of parseWorkList(md)) {
    const c = by.get(it.section) ?? { done: 0, open: 0 };
    if (it.status === "done") c.done++;
    else {
      c.open++;
      if (!c.next && (it.status === "next" || it.status === "doing")) c.next = it.title;
    }
    by.set(it.section, c);
  }
  return [...by.entries()]
    .filter(([, c]) => c.open > 0)
    .sort((a, b) => b[1].open - a[1].open)
    .slice(0, 8)
    .map(([name, c]) => `${shortTitle(name, 36)} ✅${c.done} ⬜${c.open}${c.next ? ` → ${shortTitle(c.next, 56)}` : ""}`)
    .join("\n");
}

/** The board as counts per state and the waiting-for-owner count. */
function boardLine(tasks: readonly ChatBoardTask[]): string {
  const n: Record<string, number> = {};
  for (const t of tasks) n[t.state] = (n[t.state] ?? 0) + 1;
  const wait = (n["needs-approval"] ?? 0) + (n["failed"] ?? 0) + (n["partial"] ?? 0);
  const running = tasks.filter((t) => t.state === "running").slice(0, 3).map((t) => shortTitle(t.title, 40));
  return `waiting ${n["waiting"] ?? 0}, queued ${n["queued"] ?? 0}, running ${n["running"] ?? 0}, needs you ${wait}, done ${n["done"] ?? 0}${running.length ? `; running: ${running.join(" | ")}` : ""}`;
}

/**
 * Builds the context pack from what the PC gathered: short sections, joined, and cut to {@link LEAD_LIMITS.contextChars}
 * (the sections that matter most come first, so a cut only loses the tail). No tokens, keys or paths are read into it:
 * only titles and counts.
 *
 * @param i - The inputs.
 * @returns The pack.
 */
export function buildLeadContext(i: LeadContextInput): LeadContext {
  const handoff = i.handoff ?? "";
  const parts = {
    state: shortTitle(section(handoff, /^#{1,6}\s+(?:State|\d{2}\.\d{2}\b)/i) || section(handoff, /TOP PRIORITY/i), 700),
    rules: standingRules(handoff).join("\n"),
    work: i.workList ? workLine(i.workList) : "",
    board: boardLine(i.tasks),
    research: (i.research ?? []).slice(0, 5).map((r) => shortTitle(r, 70)).join(" | ") + ((i.research?.length ?? 0) > 5 ? ` (+${i.research!.length - 5})` : ""),
    quotas: (i.quotas ?? []).map((q) => `${shortTitle(q.name, 24)} ${q.state}${typeof q.left === "number" ? ` ${Math.round(q.left * 100)}%` : ""}`).join(", "),
    releases: lastReleases(handoff),
  };
  const text = [
    parts.state && `STATE: ${parts.state}`,
    `BOARD: ${parts.board}`,
    parts.work && `WORK LIST (category ✅done ⬜open → next):\n${parts.work}`,
    parts.research && `RESEARCH QUEUE: ${parts.research}`,
    parts.quotas && `QUOTAS: ${parts.quotas}`,
    parts.releases && `RELEASES: ${parts.releases}`,
    parts.rules && `STANDING RULES:\n${parts.rules}`,
  ].filter(Boolean).join("\n\n");
  return { text: text.length > LEAD_LIMITS.contextChars ? `${text.slice(0, LEAD_LIMITS.contextChars - 1)}…` : text, parts };
}

/**
 * The part of the pack a route passes to its worker (never the whole pack: a worker that needs the board gets the
 * board, one that needs the work list gets the work list), cut to {@link LEAD_LIMITS.sliceChars}.
 *
 * @param c - The pack.
 * @param route - The route.
 */
export function sliceFor(c: LeadContext, route: LeadRoute): string {
  const p = c.parts;
  const pick: Record<LeadRoute, Array<[string, string]>> = {
    status: [["STATE", p.state], ["BOARD", p.board], ["QUOTAS", p.quotas], ["RELEASES", p.releases]],
    next: [["WORK LIST", p.work], ["BOARD", p.board]],
    research: [["RESEARCH QUEUE", p.research], ["STATE", p.state]],
    design: [["STATE", p.state], ["STANDING RULES", p.rules]],
    code: [["STATE", p.state], ["STANDING RULES", p.rules], ["BOARD", p.board]],
    tasks: [["BOARD", p.board]],
    companion: [["STATE", p.state]],
    ask: [["STATE", p.state], ["BOARD", p.board], ["WORK LIST", p.work], ["RESEARCH QUEUE", p.research], ["QUOTAS", p.quotas], ["RELEASES", p.releases], ["STANDING RULES", p.rules]],
  };
  const out = pick[route].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
  return out.length > LEAD_LIMITS.sliceChars ? `${out.slice(0, LEAD_LIMITS.sliceChars - 1)}…` : out;
}

/** The task a design request becomes: a title the design doc allows and a goal in the Designs tab's own words. */
export function leadDesignTitle(text: string): string {
  return shortTitle(`עיצוב: ${text.replace(/^(?:עצב|תעצב|עיצוב|design|redesign)\s*/i, "").trim() || text.trim()}`, LEAD_LIMITS.designTitleChars);
}
