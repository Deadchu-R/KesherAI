/**
 * The task chat's instant intents (Roee, 2.12): the sentences that need no model. "Move the watch tasks to the top",
 * "change the category of X to 0b", "give X to Gemini code", "close what is already done", "skip duplicates", "what is
 * stuck for more than a day", "undo" are read here by plain rules, in Hebrew and English, and become a fixed
 * {@link TaskChatAction} list the owner confirms (a bulk change that closes tasks is marked `destructive`: the page asks
 * with its own button). A sentence no rule reads returns undefined and goes on to the small model.
 *
 * Plain functions on the board's data (no Node or browser API): the PC and the phone's draft share this copy.
 */
import { parseAssignTo, type AssignTo } from "./task-assign.js";
import { ASSIGNABLE, SKIPPABLE, TASK_CHAT_LIMITS, boardStatus, hasHebrewLetters, shortTitle, type ChatBoardTask, type TaskChatAction } from "./hub-task-chat.js";
import { isTaskCategory, TASK_CATEGORIES, TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";

/** What an instant intent asks the PC to do. */
export type TaskChatIntent =
  /** An answer from the board alone. */
  | { kind: "reply"; text: string }
  /** Changes to confirm; `destructive` when it closes tasks in bulk (explicit confirm). */
  | { kind: "proposal"; text: string; actions: TaskChatAction[]; destructive: boolean }
  /** A new task from a sentence: the model fills the fields when it can, else the PC builds a plain one. */
  | { kind: "add"; title: string }
  /** A status report the PC builds (it needs the quotas): today's summary, the quota per provider, what waits for the owner. */
  | { kind: "report"; what: "today" | "quota" | "waiting" }
  | { kind: "undo" }
  | { kind: "log" };

/** Words that tie nothing to a task ("the tasks", "all"). */
const STOP = new Set(["the", "task", "tasks", "all", "every", "everything", "that", "with", "של", "את", "כל", "המשימות", "משימות", "משימה", "המשימה", "אלה", "שקשורות", "שקשור", "related"]);

/** The tokens of a phrase that can name a task, lower case. */
function keyWords(phrase: string): string[] {
  return (phrase.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? []).filter((w) => w.length >= 2 && !STOP.has(w)).slice(0, 8);
}

/** Whether a title holds a token (a Hebrew token also matches without its one-letter prefix: "השעון" finds "שעון"). */
function titleHas(title: string, token: string): boolean {
  return title.includes(token) || (hasHebrewLetters(token) && token.length >= 4 && /^[הובלמש]/.test(token) && title.includes(token.slice(1)));
}

/**
 * The tasks a phrase names: those whose title holds every key word (or, when none does and there are several words,
 * at least half of them).
 *
 * @param phrase - The owner's words for the tasks ("the watch tasks").
 * @param board - The board's tasks.
 * @param states - The states a task must be in.
 */
export function matchTasks(phrase: string, board: readonly ChatBoardTask[], states: ReadonlySet<string>): ChatBoardTask[] {
  const words = keyWords(phrase);
  if (!words.length) return [];
  const pool = board.filter((t) => states.has(t.state));
  const all = pool.filter((t) => words.every((w) => titleHas(t.title.toLowerCase(), w)));
  if (all.length || words.length < 2) return all.slice(0, TASK_CHAT_LIMITS.bulk);
  const half = Math.ceil(words.length / 2);
  return pool.filter((t) => words.filter((w) => titleHas(t.title.toLowerCase(), w)).length >= half).slice(0, TASK_CHAT_LIMITS.bulk);
}

/** A title as a set of words, for the duplicate check. */
function wordSet(title: string): Set<string> {
  return new Set(title.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
}

/** Whether two titles say the same (the same words, or at least 85% of their words in common). */
export function similarTitles(a: string, b: string): boolean {
  const x = wordSet(a);
  const y = wordSet(b);
  if (!x.size || !y.size) return false;
  const common = [...x].filter((w) => y.has(w)).length;
  return common / (x.size + y.size - common) >= 0.85;
}

/**
 * Tasks that repeat an earlier one: not started, and a title that says the same as a task before it (the earlier one
 * stays). With `done`, the repeated work is a finished task instead ("already done").
 *
 * @param board - The board's tasks, oldest first.
 * @param done - Look for finished work (any position) instead of an earlier open task.
 */
export function repeatedTasks(board: readonly ChatBoardTask[], done: boolean): ChatBoardTask[] {
  const out: ChatBoardTask[] = [];
  const seen: ChatBoardTask[] = [];
  for (const t of board) {
    const earlier = done ? board.filter((o) => o.state === "done") : seen;
    if (SKIPPABLE.has(t.state) && earlier.some((o) => o !== t && similarTitles(o.title, t.title))) out.push(t);
    else if (!["skipped", "declined"].includes(t.state)) seen.push(t);
  }
  return out;
}

/** How a target is named in a sentence (the longer names first: "Gemini code" before "Gemini"). */
const TARGETS: ReadonlyArray<[RegExp, AssignTo]> = [
  [/gemini[\s-]*code|ג['׳]?מיני\s*קוד/i, "gemini-code"],
  [/gemini|ג['׳]?מיני/i, "gemini"],
  [/antigravity|אנטי\s*-?גרביטי/i, "antigravity"],
  [/open\s*code|אופן\s*קוד/i, "opencode"],
  [/ghost\s*-?cli|גוסט/i, "ghostcli"],
  [/codex|קודקס/i, "codex"],
  [/claude\s*code|קלוד\s*קוד/i, "claude-code"],
  [/claude|opus|קלוד|אופוס/i, "claude"],
  [/local|מקומי/i, "local"],
];

/** The assign target a phrase names, or undefined. */
function targetOf(phrase: string): AssignTo | undefined {
  const hit = TARGETS.find(([re]) => re.test(phrase));
  return hit ? parseAssignTo(hit[1]) : undefined;
}

/** A category named by its id ("0b") or by its short name ("watch approvals"), or undefined. */
function categoryOfWords(phrase: string): TaskCategory | undefined {
  const p = phrase.trim().toLowerCase().replace(/^["'“”]+|["'“”.]+$/g, "");
  if (isTaskCategory(p)) return p;
  return TASK_CATEGORIES.find((c) => TASK_CATEGORY_NAMES[c].en === p || TASK_CATEGORY_NAMES[c].he === p);
}

/** "and N more" after the first few titles of a list. */
function names(list: readonly ChatBoardTask[], he: boolean, n = 6): string {
  const shown = list.slice(0, n).map((t) => `"${shortTitle(t.title, 40)}"`).join(", ");
  return list.length > n ? `${shown}${he ? ` ועוד ${list.length - n}` : ` and ${list.length - n} more`}` : shown;
}

/** The hours a sentence names ("more than a day", "3 days", "5 hours"); a day when it names none. */
function hoursIn(text: string): number {
  const d = /(\d+)\s*(?:ימים|יום|days?)/i.exec(text);
  if (d) return Number(d[1]) * 24;
  const h = /(\d+)\s*(?:שעות|שעה|hours?|h\b)/i.exec(text);
  return h ? Number(h[1]) : 24;
}

/** The text of a proposal that changes `n` tasks, with the reminder that nothing happens before the confirm. */
function previewText(he: boolean, what: { he: string; en: string }, list: readonly ChatBoardTask[], destructive: boolean): string {
  const n = list.length;
  return he
    ? `${what.he} (${n}): ${names(list, true)}. ${destructive ? "זה סוגר משימות: צריך אישור נפרד." : "שום דבר לא משתנה לפני האישור."}`
    : `${what.en} (${n}): ${names(list, false)}. ${destructive ? "This closes tasks: it needs its own confirm." : "Nothing changes before you confirm."}`;
}

/**
 * Reads one sentence by rules.
 *
 * @param text - What the owner wrote.
 * @param board - The board's tasks, oldest first.
 * @param now - The clock (ms), for "stuck for more than a day".
 * @returns What to do, or undefined when no rule reads it (the model takes it).
 */
export function parseIntent(text: string, board: readonly ChatBoardTask[], now: number): TaskChatIntent | undefined {
  const t = text.trim().replace(/[?!.]+$/u, "").replace(/\s+/g, " ");
  if (!t) return undefined;
  const he = hasHebrewLetters(t);
  const say = (heText: string, enText: string): TaskChatIntent => ({ kind: "reply", text: he ? heText : enText });

  if (/^(?:בטל|תבטל|ביטול|undo)(?:\s+(?:אחרון|את האחרון|last))?$/i.test(t)) return { kind: "undo" };
  if (/^(?:היסטוריה|יומן שינויים|מה שיניתי|log|history|action log)$/i.test(t)) return { kind: "log" };
  if (/^(?:מה המצב|סיכום(?: להיום)?|סטטוס|מה היום|status|summary|today|what'?s the status|daily summary)$/i.test(t)) return { kind: "report", what: "today" };
  if (/מכס(?:ה|ות)|quotas?\b/i.test(t) && /^(?:מה|כמה|איזה|show|what|how)/i.test(t)) return { kind: "report", what: "quota" };
  if (/מחכ(?:ה|ות)\s+(?:לי|ממני)|wait(?:s|ing)?\s+for\s+me/i.test(t)) return { kind: "report", what: "waiting" };

  const add = /^(?:תוסיף|תוסיפי|הוסיפי|הוסף|תיצור|צור|add|create)\s+(?:לי\s+|a\s+|new\s+)*(?:משימה|task)\s*(?:חדשה\s*)?[:\-–]?\s*(?:ל\s*)?(.+)$/i.exec(t);
  if (add?.[1]) return { kind: "add", title: add[1].trim() };

  if (/תקוע|stuck/i.test(t)) {
    const limit = hoursIn(t) * 3_600_000;
    const open = new Set(["running", "needs-approval", "queued", "waiting", "deferred-quota"]);
    const stuck = board.filter((x) => open.has(x.state) && typeof x.addedAt === "number" && now - x.addedAt > limit);
    return stuck.length
      ? say(`תקועות יותר מ-${hoursIn(t)} שעות (${stuck.length}): ${names(stuck, true)}.`, `Stuck for more than ${hoursIn(t)} hours (${stuck.length}): ${names(stuck, false)}.`)
      : say("שום דבר לא תקוע לפי הלוח.", "Nothing looks stuck on the board.");
  }

  const closeDone = /(?:סגור|תסגור|close|clear).*(?:בוצע|בוצעו|הסתיים|already\s+done|done|finished)/i.test(t);
  if (closeDone || /כפיל|duplicat|dupes?\b/i.test(t)) {
    const list = repeatedTasks(board, closeDone);
    if (!list.length) return say(closeDone ? "אין משימות פתוחות שכבר בוצעו." : "אין כפילויות בלוח.", closeDone ? "No open task repeats finished work." : "No duplicates on the board.");
    const actions: TaskChatAction[] = list.slice(0, TASK_CHAT_LIMITS.bulk).map((x) => ({ op: "skip", taskId: x.taskId, title: shortTitle(x.title, TASK_CHAT_LIMITS.titleChars) }));
    const what = closeDone ? { he: "לסגור משימות שכבר בוצעו", en: "Close tasks whose work is already done" } : { he: "לדלג על כפילויות", en: "Skip duplicates" };
    return { kind: "proposal", text: previewText(he, what, list, true), actions, destructive: true };
  }

  // Move to the top: "move the watch tasks to the top", "העבר את משימות השעון לראש".
  const top = /(?:move|put|bring|העבר|הזז|תעביר|תזיז|קדם|תקדם)\s+(.+?)\s+(?:to the top|to top|first|up|לראש|למעלה|להתחלה|קדימה)$/i.exec(t) ?? /^(?:prioritize|תעדיף|העדף)\s+(.+)$/i.exec(t);
  if (top?.[1]) {
    const list = matchTasks(top[1], board, SKIPPABLE);
    if (!list.length) return say("לא מצאתי משימה שלא התחילה שמתאימה לזה.", "No task that has not started matches that.");
    const actions: TaskChatAction[] = list.map((x) => ({ op: "priority", taskId: x.taskId, title: shortTitle(x.title, TASK_CHAT_LIMITS.titleChars), priority: "high" }));
    return { kind: "proposal", text: previewText(he, { he: "להעלות לראש", en: "Move to the top" }, list, false), actions, destructive: false };
  }

  // "change the category of X to 0b".
  const cat = /(?:change|set|שנה|תשנה|העבר|תעביר)\s+(?:the\s+)?(?:category|קטגוריה|הקטגוריה)\s+(?:of\s+|של\s+)?(.+?)\s+(?:to\s+|ל[-־]?\s*)(\S.*)$/i.exec(t);
  if (cat?.[1] && cat[2]) {
    const category = categoryOfWords(cat[2]);
    if (!category) return say(`לא מכיר את הקטגוריה "${cat[2]}". הקטגוריות: ${TASK_CATEGORIES.join(", ")}.`, `Unknown category "${cat[2]}". Categories: ${TASK_CATEGORIES.join(", ")}.`);
    const list = matchTasks(cat[1], board, new Set([...SKIPPABLE, "running", "failed", "partial"]));
    if (!list.length) return say("לא מצאתי משימה פתוחה שמתאימה לזה.", "No open task matches that.");
    const actions: TaskChatAction[] = list.map((x) => ({ op: "category", taskId: x.taskId, title: shortTitle(x.title, TASK_CHAT_LIMITS.titleChars), category }));
    return { kind: "proposal", text: previewText(he, { he: `לשנות קטגוריה ל-${category}`, en: `Change category to ${category}` }, list, false), actions, destructive: false };
  }

  // "give X to Gemini code".
  const give = /^(?:give|assign|send|hand|תן|תני|תעביר|העבר|שייך|תשייך|שלח)\s+(.+?)\s+(?:to\s+|ל[-־]?\s*)(.+)$/i.exec(t);
  if (give?.[1] && give[2]) {
    const to = targetOf(give[2]);
    if (to) {
      const list = matchTasks(give[1], board, ASSIGNABLE);
      if (!list.length) return say("לא מצאתי משימה שאפשר להעביר שמתאימה לזה.", "No task that can be handed over matches that.");
      const actions: TaskChatAction[] = list.map((x) => ({ op: "assign", taskId: x.taskId, title: shortTitle(x.title, TASK_CHAT_LIMITS.titleChars), to }));
      return { kind: "proposal", text: previewText(he, { he: `להעביר ל-${give[2].trim()}`, en: `Hand over to ${give[2].trim()}` }, list, false), actions, destructive: false };
    }
  }
  return undefined;
}

/** One provider's room, as the plain report needs it (the PC maps its quota report to this). */
export interface QuotaLine {
  name: string;
  state: "ok" | "low" | "out" | "off" | "unknown";
  /** The smallest share left over its bars, 0..1, when known. */
  left?: number;
}

/**
 * The status answers in plain words (no model): today's summary, the room left per provider, and what waits for the
 * owner (approvals, failures).
 *
 * @param tasks - The board's tasks.
 * @param quotas - The providers' room (may be empty when the PC reports none).
 * @param he - Hebrew (else English).
 * @param what - Which report.
 */
export function plainReport(tasks: readonly ChatBoardTask[], quotas: readonly QuotaLine[], he: boolean, what: "today" | "quota" | "waiting"): string {
  const quotaLine = (q: QuotaLine): string => {
    const s = q.state === "out" ? (he ? "נגמרה" : "used up") : q.state === "off" ? (he ? "כבויה" : "off") : q.left !== undefined ? (he ? `נשאר ${Math.round(q.left * 100)}%` : `${Math.round(q.left * 100)}% left`) : q.state === "low" ? (he ? "נמוכה" : "low") : he ? "תקינה" : "ok";
    return `${q.name}: ${s}`;
  };
  if (what === "quota") return quotas.length ? quotas.map(quotaLine).join("\n") : he ? "המחשב לא מדווח על מכסות." : "This PC reports no quotas.";
  const asking = tasks.filter((t) => t.state === "needs-approval");
  const failed = tasks.filter((t) => t.state === "failed" || t.state === "partial");
  if (what === "waiting") {
    if (!asking.length && !failed.length) return he ? "שום דבר לא מחכה לך." : "Nothing is waiting for you.";
    return [
      asking.length ? (he ? `מחכות לאישור שלך (${asking.length}): ${names(asking, true)}.` : `Waiting for your approval (${asking.length}): ${names(asking, false)}.`) : "",
      failed.length ? (he ? `נכשלו או חלקיות, כדאי להסתכל (${failed.length}): ${names(failed, true)}.` : `Failed or partial, worth a look (${failed.length}): ${names(failed, false)}.`) : "",
    ].filter(Boolean).join("\n");
  }
  const tight = quotas.filter((q) => q.state === "low" || q.state === "out");
  const head = boardStatus(tasks, he);
  return tight.length ? `${head}\n${he ? "מכסה נמוכה" : "Low quota"}: ${tight.map(quotaLine).join(", ")}.` : head;
}
