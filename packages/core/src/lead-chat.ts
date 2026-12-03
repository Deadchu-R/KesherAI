/**
 * The PC's side of the lead chat "🧭 שיחת ניהול" (shared/lead-chat.ts; Roee, 1.12). One desk in front of the task chat:
 * it reads a message, picks the route and either answers from the small context pack (status, what is next, a question)
 * or builds a proposal for the owner to confirm. Everything that changes something is a {@link TaskChatAction} kept by
 * the task chat's own desk, so the confirm card, Apply, Cancel, Undo and the 24-hour log are the task chat's, unchanged:
 *
 * - tasks: the task chat itself (its instant rules and small model).
 * - research: a Gemini research prompt for the category-ordered queue.
 * - design: a design task (Designs tab).
 * - code: a task for the right executor; Claude Code (the owner's subscription, a short fresh session per request) only
 *   for big, architectural or security work, only after the owner's Run, and never past {@link LEAD_LIMITS.claudeWeekStopPct}
 *   of the weekly window.
 * - companion: open, update, repair, restart or stop KesherAI through Kesher Companion.
 *
 * Only the relevant slice of the context pack goes into a task's goal; the text is checked for keys and tokens first
 * and a request that holds one is refused. The text of a message is never written to a log.
 */
import {
  EXECUTOR_NAMES,
  LEAD_LIMITS,
  buildLeadContext,
  claudeGuard,
  classifyLead,
  companionCommandOf,
  designTaskGoal,
  existingText,
  findExisting,
  leadDesignTitle,
  findLeaks,
  hasHebrewLetters,
  pickCodeExecutor,
  SKIPPABLE,
  shortTitle,
  sliceFor,
  type ClaudeQuota,
  type LeadContext,
  type LeadContextInput,
  type LeadRoute,
  type TaskChatAction,
  type TaskChatAnswer,
  type TaskChatAsk,
  type TaskChatLead,
} from "@kesher/shared";
import type { TaskChatDesk } from "./hub-task-chat.js";

/** A "check for duplicates" ask: the words that make the lead desk run the check itself. */
const DUP_CHECK = /(?:כפיל|duplicat|dupes?\b|\bdup\b|כבר (?:בוצע|עשינו)|already done|came back|חזרו)/iu;

/** Words that never tell two tasks apart (English and Hebrew filler, and the words every task title has). */
const DUP_STOP = new Set([
  // English filler.
  "the", "a", "an", "and", "or", "but", "for", "with", "from", "into", "onto", "over", "under", "to", "of", "on", "in",
  "at", "by", "as", "is", "are", "be", "was", "were", "it", "its", "this", "that", "these", "those", "there", "here",
  "not", "no", "we", "i", "you", "they", "he", "she", "my", "our", "your", "me", "us", "them", "if", "then", "than",
  "so", "when", "while", "where", "which", "what", "who", "whom", "how", "why", "do", "does", "did", "can", "could",
  "will", "would", "should", "shall", "may", "might", "must", "just", "only", "also", "too", "very", "more", "most",
  "some", "any", "all", "each", "every", "both", "such", "same", "new", "now", "please", "need", "needs", "want",
  "make", "makes", "made", "add", "adds", "added", "adding", "get", "gets", "use", "uses", "used", "using", "via",
  "per", "out", "up", "down", "back", "again", "still", "yet", "about", "after", "before", "between", "until",
  "because", "since",
  // What a task always says and never tells two apart.
  "task", "tasks", "ticket", "work", "thing", "things", "item", "items", "done", "finish", "finished",
  // Hebrew filler.
  "של", "את", "על", "עם", "זה", "זאת", "היא", "הוא", "הן", "הם", "אני", "אנחנו", "אתה", "אתם", "מה", "מי", "למה",
  "איך", "מתי", "איפה", "גם", "יש", "אין", "לא", "כן", "אבל", "או", "כל", "בין", "אחר", "אחרי", "כמו", "בשביל",
  "כדי", "צריך", "יהיה", "תהיה", "עוד", "כבר", "אם", "כי",
]);

/**
 * One word's stem, the same for both sides of a comparison: English suffixes (installed, installing, installer →
 * install) and the usual Hebrew prefix and suffix (המתקין, ומתקין → מתקין; בדיקות, בדיקה → דיק). Deliberately light:
 * it must never turn one word into an unrelated one, only pull two forms of the same word together.
 *
 * @param w - One lower-cased word.
 */
function stem(w: string): string {
  let s = w;
  if (/^[a-z]/.test(s)) {
    for (let i = 0; i < 2; i++) {
      const before = s;
      if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
      else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
      else if (s.length > 5 && s.endsWith("er")) s = s.slice(0, -2);
      else if (s.length > 5 && s.endsWith("ion")) s = s.slice(0, -3);
      else if (s.length > 4 && s.endsWith("es")) s = s.slice(0, -2);
      else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
      else if (s.length > 4 && s.endsWith("e")) s = s.slice(0, -1);
      if (s === before) break;
    }
    return s;
  }
  // Hebrew: one usual prefix, then one usual suffix.
  if (s.length > 4 && /^[והבלמשנתכ]/.test(s)) s = s.slice(1);
  for (const suf of ["ים", "ות", "יה", "יו", "יך", "ן", "ה"]) {
    if (s.length > 4 && s.endsWith(suf)) { s = s.slice(0, -suf.length); break; }
  }
  return s;
}

/**
 * The keyword keys of a task's words: lower case, split on anything that is not a letter or a digit, stop words
 * dropped, a light stem. This is the matching the duplicate check runs on (pure TypeScript — the app runs on Node,
 * so NLTK and spaCy, which are Python libraries, cannot run here).
 *
 * @param text - A task title or goal.
 * @returns Its keys, in the order they appear.
 */
export function keywordKeys(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 2 || DUP_STOP.has(w)) continue;
    const s = stem(w);
    if (s.length >= 2 && !DUP_STOP.has(s)) out.push(s);
  }
  return out;
}

/**
 * How alike two key lists are, 0..1: half the shared keys over all of them (dice), and when at least two keys are
 * shared also how much of the shorter list the longer one covers — a short title inside a long one is the same task.
 *
 * @param a - The first task's keys.
 * @param b - The second task's keys.
 */
export function keyScore(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let shared = 0;
  for (const k of A) if (B.has(k)) shared++;
  if (!shared) return 0;
  const dice = (2 * shared) / (A.size + B.size);
  if (shared < 2) return dice;
  return Math.max(dice, shared / Math.min(A.size, B.size));
}

/** One task as the duplicate check reads it. */
export interface DupTask {
  /** The task's id (r-…, g-…): the same id twice is itself a duplicate. */
  taskId: string;
  /** The title. */
  title: string;
  /** The inbox's state: waiting, queued, needs-approval, deferred-quota, running, done, … */
  state: string;
  /** The goal, when the caller has it: title and goal are compared when the titles alone are not enough. */
  goal?: string;
  /** Merged by another device's build: it counts as done, never as an open task. */
  merged?: boolean;
}

/** Two tasks found together: `keep` stays, `skip` is the task the suggested action skips. */
export interface DupPair {
  /** The task to keep. */
  keep: { taskId: string; title: string; state: string };
  /** The task to skip (always an open one, so the skip can be carried out). */
  skip: { taskId: string; title: string; state: string };
  /** 0..1 keyword match; 1 for the same id twice. */
  score: number;
  /** Why they are a pair. */
  why: "id" | "title" | "ended";
}

/** A pair is a duplicate at 0.7 keyword match; 0.5–0.7 is the band the local model tie-breaks when it is there. */
export const DUP_MATCH = 0.7;
/** Pairs below this are not reported at all. */
export const DUP_TIE = 0.5;

/**
 * Every duplicate pair on the board: the open tasks against each other (the earlier one stays) and against the done
 * and merged ones (the done one stays) — the old check compared open to open only, which is why it missed most pairs.
 * The same task id twice is a pair of its own.
 *
 * @param tasks - The board, oldest first.
 * @param min - The lowest score to report (default {@link DUP_TIE}: the desk accepts {@link DUP_MATCH} and
 *   tie-breaks the band between them with the local model).
 * @returns The pairs, id pairs first and then the best match first.
 */
export function checkForDuplicates(tasks: readonly DupTask[], min: number = DUP_TIE): DupPair[] {
  const pairs: DupPair[] = [];
  const ref = (t: DupTask) => ({ taskId: t.taskId, title: t.title, state: t.state });
  const titleKeys = new Map<DupTask, string[]>();
  const keysOf = (t: DupTask): string[] => {
    let k = titleKeys.get(t);
    if (!k) { k = keywordKeys(t.title); titleKeys.set(t, k); }
    return k;
  };
  /** Title against title first; the goal only when the titles alone are not enough. */
  const scoreOf = (a: DupTask, b: DupTask): number => {
    const s = keyScore(keysOf(a), keysOf(b));
    if (s >= DUP_MATCH) return s;
    return keyScore(keywordKeys(`${a.title} ${a.goal ?? ""}`), keywordKeys(`${b.title} ${b.goal ?? ""}`));
  };
  const open = (t: DupTask): boolean => t.merged !== true && SKIPPABLE.has(t.state);

  // The same id twice: the first one stays.
  const byId = new Map<string, DupTask>();
  for (const t of tasks) {
    const first = byId.get(t.taskId);
    if (first) pairs.push({ keep: ref(first), skip: ref(t), score: 1, why: "id" });
    else byId.set(t.taskId, t);
  }

  tasks.forEach((t, i) => {
    if (!open(t)) return;
    tasks.forEach((other, j) => {
      if (j === i || other.taskId === t.taskId) return;
      const otherOpen = open(other);
      if (otherOpen && j >= i) return; // between two open tasks the earlier one is the one that stays
      const score = scoreOf(t, other);
      if (score < min) return;
      pairs.push({ keep: ref(other), skip: ref(t), score, why: otherOpen ? "title" : "ended" });
    });
  });
  return pairs.sort((a, b) => (a.why === "id" ? 0 : 1) - (b.why === "id" ? 0 : 1) || b.score - a.score);
}

/**
 * The answer's list: every pair with the task to skip and the task to keep, so the owner sees each one before the
 * one confirm card skips them.
 *
 * @param pairs - What {@link checkForDuplicates} found.
 * @param he - Whether the owner writes Hebrew.
 */
export function duplicatesText(pairs: readonly DupPair[], he: boolean): string {
  const head = he
    ? `נמצאו ${pairs.length} כפילויות. אישור ידלג על המשימה שמוצעת:`
    : `${pairs.length} duplicate${pairs.length === 1 ? "" : "s"} found. Confirm to skip the suggested task:`;
  const lines = pairs.map((p, i) => {
    const why = p.why === "id" ? (he ? "מזהה כפול" : "the same id")
      : p.why === "title" ? (he ? "כותרת דומה" : "a similar title")
      : (he ? `לא פתוחה (${p.keep.state})` : `not open (${p.keep.state})`);
    return he
      ? `${i + 1}. ${p.skip.taskId} "${shortTitle(p.skip.title, 40)}" מול ${p.keep.taskId}: ${why} — לדלג על ${p.skip.taskId} ולהשאיר את ${p.keep.taskId}.`
      : `${i + 1}. ${p.skip.taskId} "${shortTitle(p.skip.title, 40)}" matches ${p.keep.taskId}: ${why} — skip ${p.skip.taskId}, keep ${p.keep.taskId}.`;
  });
  return `${head}\n${lines.join("\n")}`;
}

/** What the lead desk reads and calls. */
export interface LeadDeps {
  /** The task chat's desk: every message that is not the lead's own, and Apply, Cancel, Undo and the log, go to it. */
  tasks: Pick<TaskChatDesk, "handle" | "proposeActions">;
  /** The inputs of the context pack (the PC's docs are cached by the caller; the board is read fresh). */
  gather: () => Promise<LeadContextInput>;
  /** The last Claude Code usage (undefined: unknown, so Claude Code is allowed; the inbox's own guard still applies). */
  claudeQuota?: () => Promise<ClaudeQuota | undefined>;
  /** A completion on the CPU pool's `chat` role, for a question about the project. */
  complete?: (messages: Array<{ role: "system" | "user" | "assistant"; content: string }>, o: { maxTokens: number; temperature: number }) => Promise<string>;
  /** Whether a chat model is on this PC. */
  hasModel?: () => boolean;
  /** Puts a request for Claude in the "for Claude" queue (lead-inbox.ts; Claude reads it with kesher_lead_inbox). */
  forClaude?: (kind: string, text: string) => void;
  /** One line to the app's log (never any text of the chat). */
  log?: (line: string) => void;
}

/** The system prompt of an answer from the context (short: the model is small). */
const ASK_SYSTEM = "You are the project lead's assistant for KesherAI. Answer ONLY from the context below, in at most 5 short sentences, in the language of the question (Hebrew or English). If the context does not say, answer that you do not know and suggest adding a task. Never invent numbers or task names.";

/** Words of the refusals and answers (the page shows them as they are). */
const T = {
  leak: { he: "ההודעה נראית כמו מפתח או טוקן, אז לא העברתי אותה לאף סוכן. הסירו אותו ונסו שוב.", en: "The message looks like it holds a key or a token, so I did not pass it to any agent. Remove it and try again." },
  claudeStop: (pct: number, he: boolean) => (he ? `Claude Code עצור: ${pct}% מהמכסה השבועית נוצלו (העצירה ב-${LEAD_LIMITS.claudeWeekStopPct}%). אפשר להעביר את זה למודל אחר או לחכות לאיפוס.` : `Claude Code is stopped: ${pct}% of the weekly window is used (it stops at ${LEAD_LIMITS.claudeWeekStopPct}%). Give it to another executor or wait for the reset.`),
  noCompanion: { he: "לא הבנתי מה לעשות ב-KesherAI. אפשר: פתח, עדכן, תקן, הפעל מחדש, סגור.", en: "I did not get what to do with KesherAI. You can say: open, update, repair, restart, stop." },
  noContext: { he: "אין לי עדיין הקשר על הפרויקט במחשב הזה (אין HANDOFF או רשימת עבודה). המצב של הלוח:", en: "I have no project context on this PC yet (no HANDOFF or work list). The board:" },
} as const;

/**
 * The lead chat's desk on one PC.
 */
export class LeadDesk {
  private pack?: { at: number; ctx: LeadContext; input: LeadContextInput };
  private busy = false;

  /**
   * @param deps - The task chat's desk, the context inputs and the optional model, Claude usage.
   * @param now - The clock (ms; a fake in tests).
   */
  constructor(
    private readonly deps: LeadDeps,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The context pack, reused for {@link LEAD_LIMITS.packTtlMs} (the inputs are read again after that, or when `force`).
   *
   * @param force - Read the inputs now (after a change the caller knows of).
   */
  async context(force = false): Promise<LeadContext> {
    const t = this.now();
    if (!force && this.pack && t - this.pack.at < LEAD_LIMITS.packTtlMs) return this.pack.ctx;
    const input = await this.deps.gather().catch((): LeadContextInput => ({ tasks: [] }));
    const ctx = buildLeadContext(input);
    this.pack = { at: t, ctx, input };
    return ctx;
  }

  /**
   * One ask from the owner's page. Only a message (`say`) is routed; Apply, Cancel, Undo, the log and the status chips
   * go to the task chat unchanged (its own gates: old asks, rate, one proposal once).
   *
   * @param ask - The ask (checked by parseTaskChatAsk; the caller checked the sender).
   */
  async handle(ask: TaskChatAsk): Promise<TaskChatAnswer> {
    if (ask.op !== "say") return this.deps.tasks.handle(ask);
    const text = (ask.text ?? "").trim();
    const he = hasHebrewLetters(text);
    const route = classifyLead(text);
    this.deps.log?.(`Lead chat: ${route}`);
    if (route !== "tasks" && route !== "status" && route !== "next" && findLeaks(text).length) return this.reply(ask, route, he ? T.leak.he : T.leak.en, { worker: he ? "אין" : "None" });
    const toClaude = /^(?:שאל את קלוד|תשאל את קלוד|ask claude|for claude)\s*[:,-]?\s*(.{3,})$/isu.exec(text);
    if (toClaude && this.deps.forClaude) {
      this.deps.forClaude("question", toClaude[1]!);
      return this.reply(ask, route, he ? "נשלח לקלוד. התשובה תופיע כאן." : "Sent to Claude. The answer will show here.", { worker: "Claude", link: "#/lead" });
    }
    // Check before add (Roee, 2.12): a new request is looked up on the board, the work list and the research queue first.
    if (route === "research" || route === "design" || route === "code") {
      await this.context();
      const have = this.pack?.input;
      const dup = have && findExisting(text, { tasks: have.tasks, ...(have.workList ? { workList: have.workList } : {}), ...(have.research ? { research: have.research } : {}) });
      if (dup) return this.reply(ask, route, existingText(dup, he), { worker: he ? "הקשר הפרויקט" : "Project context", link: "#/task-inbox" });
    }
    switch (route) {
      case "companion": return this.companion(ask, text, he);
      case "research": return this.missing(await this.research(ask, text, he), he);
      case "design": return this.missing(await this.design(ask, text, he), he);
      case "code": return this.missing(await this.code(ask, text, he), he);
      case "status": return this.reply(ask, route, await this.statusText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
      case "next": return this.reply(ask, route, await this.nextText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
      case "ask": return this.ask(ask, text, he);
      default: {
        const dup = await this.duplicateCheck(ask, text, he);
        if (dup) return dup;
        return this.tagged(await this.deps.tasks.handle(ask), "tasks", he ? "צ'אט משימות" : "Task chat", "#/task-inbox");
      }
    }
  }

  /**
   * "check for duplicates": every open task against the other open tasks and against the done and merged ones
   * (the old check compared open to open only, which is why it found a tenth of the pairs). Every pair is listed
   * with the task to skip and the task to keep, over one confirm card that skips them all in one tap; a pair in
   * the band between the two thresholds goes to the local model as a tie-breaker when it is there.
   *
   * @param ask - The ask it answers.
   * @param text - What the owner wrote.
   * @param he - Whether it is Hebrew.
   * @returns The answer, or undefined when the message is not a duplicate check (the task chat takes it).
   */
  private async duplicateCheck(ask: TaskChatAsk, text: string, he: boolean): Promise<TaskChatAnswer | undefined> {
    if (!DUP_CHECK.test(text)) return undefined;
    const input = await this.context().then(() => this.pack?.input).catch(() => undefined);
    const all: DupTask[] = (input?.tasks ?? []).map((t) => ({ taskId: t.taskId, title: t.title, state: t.state }));
    const found = checkForDuplicates(all);
    let pairs = found.filter((p) => p.score >= DUP_MATCH);
    const near = found.filter((p) => p.score < DUP_MATCH);
    if (near.length && this.deps.complete) {
      try {
        const out = await this.deps.complete(
          [
            { role: "system", content: "Each line is two task titles. Same task? One word per line, in the same order: yes or no." },
            { role: "user", content: near.map((p, i) => `${i + 1}. "${p.skip.title}" vs "${p.keep.title}"`).join("\n") },
          ],
          { maxTokens: 40, temperature: 0 },
        );
        const answers = out.split(/\n+/).map((s) => s.trim()).filter(Boolean);
        pairs = [...pairs, ...near.filter((p, i) => /yes/i.test(answers[i] ?? ""))];
      } catch {
        // No tie-breaker: only the sure pairs count.
      }
    }
    const worker = he ? "צ'אט משימות" : "Task chat";
    if (!pairs.length) {
      return this.reply(ask, "tasks", he
        ? "לא נמצאו כפילויות: כל משימה פתוחה אינה דומה למשימה אחרת, פתוחה או בוצעה."
        : "No duplicates: every open task differs from the others, open or done.", { worker, link: "#/task-inbox" });
    }
    const actions: TaskChatAction[] = [...new Map(pairs.map((p) => [p.skip.taskId, p])).values()]
      .map((p) => ({ op: "skip", taskId: p.skip.taskId, title: shortTitle(p.skip.title, 100) }));
    return this.tagged(this.deps.tasks.proposeActions(ask, duplicatesText(pairs, he), actions, true), "tasks", worker, "#/task-inbox");
  }

  /** A proposal that passed the duplicate check says so: it is missing, so add it? */
  private missing(a: TaskChatAnswer, he: boolean): TaskChatAnswer {
    return a.proposal ? { ...a, text: `${he ? "חסר" : "Missing"}: ${a.text}`.replace(/ (?:אשרו|Confirm)\.?$/, he ? " להוסיף? אשרו." : " Add it? Confirm.") } : a;
  }

  /** An answer with the routing note. */
  private tagged(a: TaskChatAnswer, route: LeadRoute, worker: string, link?: string): TaskChatAnswer {
    const lead: TaskChatLead = { route, worker, ...(link ? { link } : {}) };
    return { ...a, lead };
  }

  /** A plain reply (no changes) with the routing note. */
  private reply(ask: TaskChatAsk, route: LeadRoute, text: string, o: { worker: string; link?: string }): TaskChatAnswer {
    return this.tagged({ chatId: ask.chatId, kind: "reply", text: shortTitle(text, 700) }, route, o.worker, o.link);
  }

  /** A proposal with the routing note: the same confirm card as the task chat's. */
  private propose(ask: TaskChatAsk, route: LeadRoute, text: string, action: TaskChatAction, worker: string, link: string): TaskChatAnswer {
    return this.tagged(this.deps.tasks.proposeActions(ask, text, [action]), route, worker, link);
  }

  /** Kesher Companion: open, update, repair, restart or stop KesherAI (confirmed first). */
  private companion(ask: TaskChatAsk, text: string, he: boolean): TaskChatAnswer {
    const command = companionCommandOf(text);
    if (!command || command === "status") return this.reply(ask, "companion", he ? T.noCompanion.he : T.noCompanion.en, { worker: "Kesher Companion", link: "#/companion" });
    const title = he ? `${({ open: "לפתוח", update: "לעדכן", repair: "לתקן", restart: "להפעיל מחדש", stop: "לסגור" })[command]} את KesherAI` : `${command} KesherAI`;
    return this.propose(ask, "companion", he ? "אני מעביר ל-Kesher Companion. אשרו כדי להריץ." : "Handing this to Kesher Companion. Confirm to run it.", { op: "companion", title, command }, "Kesher Companion", "#/companion");
  }

  /** Research: a Gemini prompt in the queue, which orders it by category. */
  private research(ask: TaskChatAsk, text: string, he: boolean): TaskChatAnswer {
    const topic = text.replace(/^(?:תחקור|חקור|מחקר|תעשה מחקר|הוסף מחקר|תוסיף מחקר|research|investigate|look into|find out how)\s*(?:על|ב|את|about|on|into)?\s*/i, "").trim() || text;
    return this.propose(ask, "research", he ? "אוסיף הנחיית מחקר לתור של Gemini (מסודר לפי קטגוריות). אשרו." : "I will add a research prompt to the Gemini queue (ordered by category). Confirm.", { op: "research", title: shortTitle(topic, 100), topic: topic.slice(0, 300) }, "Gemini", "#/task-inbox?research");
  }

  /** Design: a design task for the Designs tab (the board's title is at most 160 characters). */
  private design(ask: TaskChatAsk, text: string, he: boolean): TaskChatAnswer {
    const title = leadDesignTitle(text);
    const what = title.replace(/^עיצוב:\s*/, "");
    return this.propose(ask, "design", he ? "אוסיף משימת עיצוב ללשונית העיצובים. אשרו." : "I will add a design task to the Designs tab. Confirm.", { op: "add", title, goal: designTaskGoal({ screen: shortTitle(what, 80), change: text, refs: "" }), executor: "auto", kind: "design" }, he ? "לשונית העיצובים" : "Designs tab", "#/design");
  }

  /** Code work: a task for the right executor, with only the code route's slice of the context. */
  private async code(ask: TaskChatAsk, text: string, he: boolean): Promise<TaskChatAnswer> {
    const pick = pickCodeExecutor(text);
    if (pick.claude) {
      const g = claudeGuard(await this.deps.claudeQuota?.().catch(() => undefined), this.now());
      if (!g.ok) return this.reply(ask, "code", T.claudeStop(Math.round(g.used), he), { worker: "Claude Code", link: "#/task-inbox" });
    }
    const slice = sliceFor(await this.context(), "code");
    const goal = `${text}${slice ? `\n\nProject context (titles and counts only):\n${slice}` : ""}`;
    const worker = pick.executor === "local" ? (he ? "מודל מקומי" : "Local model") : EXECUTOR_NAMES[pick.executor as keyof typeof EXECUTOR_NAMES] ?? pick.executor;
    const note = pick.claude ? (he ? " Claude Code ירוץ רק אחרי לחיצה על הרצה." : " Claude Code runs only after you press Run.") : "";
    return this.propose(ask, "code", (he ? `אוסיף משימת קוד (${pick.size}) ל-${worker}.` : `I will add a code task (${pick.size}) for ${worker}.`) + note + (he ? " אשרו." : " Confirm."), { op: "add", title: shortTitle(text, 120), goal, size: pick.size, executor: pick.executor }, worker, "#/task-inbox");
  }

  /** "Where are we": counts and state from the pack, without the model. */
  private async statusText(he: boolean): Promise<string> {
    const c = await this.context();
    const p = c.parts;
    if (!p.state && !p.work) return `${he ? T.noContext.he : T.noContext.en} ${p.board}`;
    return [p.state && `${he ? "מצב" : "State"}: ${shortTitle(p.state, 260)}`, `${he ? "לוח" : "Board"}: ${p.board}`, p.quotas && `${he ? "מכסות" : "Quotas"}: ${p.quotas}`, p.releases && `${he ? "גרסאות" : "Releases"}: ${p.releases}`].filter(Boolean).join("\n");
  }

  /** "What is next": the categories with the most open items and the first item of each, without the model. */
  private async nextText(he: boolean): Promise<string> {
    const p = (await this.context()).parts;
    const top = p.work.split("\n").slice(0, 4).join("\n");
    return top ? `${he ? "הבא בתור, לפי קטגוריות (✅ בוצע ⬜ נשאר):" : "Next in line, by category (✅ done ⬜ open):"}\n${top}` : `${he ? T.noContext.he : T.noContext.en} ${p.board}`;
  }

  /** A question about the project: the small model answers from the whole pack; without it the status is the answer. */
  private async ask(ask: TaskChatAsk, text: string, he: boolean): Promise<TaskChatAnswer> {
    const worker = he ? "מודל קטן על המעבד" : "Small model on the CPU";
    if (!this.deps.complete || this.deps.hasModel?.() === false || this.busy) return this.reply(ask, "ask", await this.statusText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
    this.busy = true;
    try {
      const ctx = await this.context();
      const raw = await this.deps.complete([{ role: "system", content: `${ASK_SYSTEM}\n\nContext:\n${sliceFor(ctx, "ask")}` }, { role: "user", content: text.slice(0, 600) }], { maxTokens: 260, temperature: 0.2 });
      const out = raw.replace(/[`*#]/g, "").replace(/\s*\n+\s*/g, " ").trim();
      return out ? this.reply(ask, "ask", out, { worker }) : this.reply(ask, "ask", await this.statusText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
    } catch {
      return this.reply(ask, "ask", await this.statusText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
    } finally {
      this.busy = false;
    }
  }
}

