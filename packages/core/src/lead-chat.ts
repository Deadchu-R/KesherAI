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
  shortTitle,
  sliceFor,
  type ClaudeQuota,
  type LeadContext,
  type LeadContextInput,
  type LeadRoute,
  type TaskChatAction,
  type TaskChatAnswer,
  type TaskChatAsk,
  type LeadEstimate,
  type TaskChatLead,
  leadEstimate,
} from "@kesher/shared";
import type { TaskChatDesk } from "./hub-task-chat.js";

/** What the lead desk reads and calls. */
export interface LeadDeps {
  /** The task chat's desk: every message that is not the lead's own, and Apply, Cancel, Undo and the log, go to it. */
  tasks: Pick<TaskChatDesk, "handle" | "proposeActions">;
  /** The inputs of the context pack (the PC's docs are cached by the caller; the board is read fresh). */
  gather: () => Promise<LeadContextInput>;
  /** The last Claude Code usage (undefined: unknown, so Claude Code is allowed; the inbox's own guard still applies). */
  claudeQuota?: () => Promise<ClaudeQuota | undefined>;
  /** A completion on the CPU pool's `chat` role, for a question about the project. */
  complete?: (messages: Array<{ role: "system" | "user" | "assistant"; content: string }>, o: { maxTokens: number; temperature: number; onText?: (soFar: string) => void; signal?: AbortSignal }) => Promise<string>;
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

/** A model answer that takes longer than this (a paused or busy pool) falls back to the pack. */
const ASK_MODEL_MS = 30_000;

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
   * @param onPartial - Gets a model reply so far while it writes (the task chat's and a project question's; the caller paces it).
   * @param signal - Aborted when the asking page closed: the small model stops writing.
   */
  async handle(ask: TaskChatAsk, onPartial?: (text: string) => void, signal?: AbortSignal): Promise<TaskChatAnswer> {
    if (ask.op !== "say") return this.deps.tasks.handle(ask);
    const text = (ask.text ?? "").trim();
    const he = hasHebrewLetters(text);
    const route = classifyLead(text);
    this.deps.log?.(`Lead chat: ${route}`);
    const toClaude = /^(?:שאל את קלוד|תשאל את קלוד|ask claude|for claude)\s*[:,-]?\s*(.{3,})$/isu.exec(text);
    // Whatever the route, a text on its way to Claude is checked too.
    if ((toClaude || (route !== "tasks" && route !== "status" && route !== "next")) && findLeaks(text).length) return this.reply(ask, route, he ? T.leak.he : T.leak.en, { worker: he ? "אין" : "None" });
    if (toClaude && this.deps.forClaude) {
      this.deps.forClaude("question", toClaude[1]!);
      return this.reply(ask, route, he ? "נשלח לקלוד. התשובה תופיע כאן." : "Sent to Claude. The answer will show here.", { worker: "Claude", link: "#/lead" });
    }
    // Check before add (Roee, 2.12): a new request is looked up on the board, the work list, the research queue and the
    // research already done (docs/research/INDEX.md) first.
    if (route === "research" || route === "design" || route === "code") {
      await this.context();
      const have = this.pack?.input;
      const dup = have && findExisting(text, { tasks: have.tasks, ...(have.workList ? { workList: have.workList } : {}), ...(have.research ? { research: have.research } : {}), ...(have.researchIndex ? { researchIndex: have.researchIndex } : {}) });
      if (dup) return this.reply(ask, route, existingText(dup, he), { worker: he ? "הקשר הפרויקט" : "Project context", link: "#/task-inbox" });
    }
    switch (route) {
      case "companion": return this.companion(ask, text, he);
      case "research": return this.missing(await this.research(ask, text, he), he);
      case "design": return this.missing(await this.design(ask, text, he), he);
      case "code": return this.missing(await this.code(ask, text, he), he);
      case "status": return this.reply(ask, route, await this.statusText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
      case "next": return this.reply(ask, route, await this.nextText(he, /קטגור|categor/i.test(text)), { worker: he ? "הקשר הפרויקט" : "Project context" });
      case "ask": return this.ask(ask, text, he, onPartial, signal);
      default: return this.tagged(await this.deps.tasks.handle(ask, onPartial, signal), "tasks", he ? "צ'אט משימות" : "Task chat", "#/task-inbox");
    }
  }

  /** The lead's size and priority guess for a request, from the board and work list read for the duplicate check (no model). */
  private estimate(text: string, kind: "code" | "research" | "design"): LeadEstimate {
    const have = this.pack?.input;
    return leadEstimate(text, kind, { tasks: have?.tasks ?? [], ...(have?.workList ? { workList: have.workList } : {}) });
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
  private propose(ask: TaskChatAsk, route: LeadRoute, text: string, action: TaskChatAction, worker: string, link: string, estimate?: LeadEstimate): TaskChatAnswer {
    const a = this.tagged(this.deps.tasks.proposeActions(ask, text, [action]), route, worker, link);
    return estimate && a.lead ? { ...a, lead: { ...a.lead, estimate } } : a;
  }

  /**
   * Adds a task or research at once (Roee, 10.12: "not independent enough" when every add waited for Apply). Adding only
   * puts a card on the board, so it goes through the task chat's own apply (action log, 24-hour Undo) and the reply says
   * it was added and can be undone. Anything that runs or changes something else (Companion, bulk) still asks first.
   */
  private async addNow(ask: TaskChatAsk, route: LeadRoute, text: string, action: TaskChatAction, worker: string, link: string, he: boolean, estimate?: LeadEstimate): Promise<TaskChatAnswer> {
    const p = this.deps.tasks.proposeActions(ask, text, [action]);
    const id = p.proposal?.id;
    if (!id) return this.tagged(p, route, worker, link);
    const r = await this.deps.tasks.handle({ ...ask, op: "apply", proposalId: id });
    const ok = r.kind === "applied" && !r.failed;
    const msg = ok ? `${text} ${he ? "נוסף. אפשר לבטל עם \"Undo last\"." : "Added. \"Undo last\" takes it back."}` : `${text} ${r.text}`;
    const a = this.tagged({ ...r, text: shortTitle(msg, 700) }, route, worker, link);
    return estimate && a.lead ? { ...a, lead: { ...a.lead, estimate } } : a;
  }

  /** Kesher Companion: open, update, repair, restart or stop KesherAI (confirmed first). */
  private companion(ask: TaskChatAsk, text: string, he: boolean): TaskChatAnswer {
    const command = companionCommandOf(text);
    if (!command || command === "status") return this.reply(ask, "companion", he ? T.noCompanion.he : T.noCompanion.en, { worker: "Kesher Companion", link: "#/companion" });
    const title = he ? `${({ open: "לפתוח", update: "לעדכן", repair: "לתקן", restart: "להפעיל מחדש", stop: "לסגור" })[command]} את KesherAI` : `${command} KesherAI`;
    return this.propose(ask, "companion", he ? "אני מעביר ל-Kesher Companion. אשרו כדי להריץ." : "Handing this to Kesher Companion. Confirm to run it.", { op: "companion", title, command }, "Kesher Companion", "#/companion");
  }

  /** Research: a Gemini prompt in the queue, which orders it by category. */
  private async research(ask: TaskChatAsk, text: string, he: boolean): Promise<TaskChatAnswer> {
    const topic = text.replace(/^(?:תחקור|חקור|מחקר|תעשה מחקר|הוסף מחקר|תוסיף מחקר|research|investigate|look into|find out how)\s*(?:על|ב|את|about|on|into)?\s*/i, "").trim() || text;
    return this.addNow(ask, "research", he ? "הנחיית מחקר בתור של Gemini (מסודר לפי קטגוריות)." : "A research prompt in the Gemini queue (ordered by category).", { op: "research", title: shortTitle(topic, 100), topic: topic.slice(0, 300) }, "Gemini", "#/task-inbox?research", he, this.estimate(text, "research"));
  }

  /** Design: a design task for the Designs tab (the board's title is at most 160 characters). */
  private async design(ask: TaskChatAsk, text: string, he: boolean): Promise<TaskChatAnswer> {
    const title = leadDesignTitle(text);
    const what = title.replace(/^עיצוב:\s*/, "");
    return this.addNow(ask, "design", he ? "משימת עיצוב בלשונית העיצובים." : "A design task in the Designs tab.", { op: "add", title, goal: designTaskGoal({ screen: shortTitle(what, 80), change: text, refs: "" }), executor: "auto", kind: "design" }, he ? "לשונית העיצובים" : "Designs tab", "#/design", he, this.estimate(text, "design"));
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
    return this.addNow(ask, "code", (he ? `משימת קוד (${pick.size}) ל-${worker}.` : `A code task (${pick.size}) for ${worker}.`) + note, { op: "add", title: shortTitle(text, 120), goal, size: pick.size, executor: pick.executor }, worker, "#/task-inbox", he, this.estimate(text, "code"));
  }

  /** "Where are we": counts and state from the pack, without the model. */
  private async statusText(he: boolean): Promise<string> {
    const c = await this.context();
    const p = c.parts;
    if (!p.state && !p.work) return `${he ? T.noContext.he : T.noContext.en} ${p.board}`;
    // Live numbers first (board, quotas, releases); the HANDOFF note is a written snapshot that can be days old, so it
    // comes last, labelled, and in its own direction isolate so Hebrew and English in it do not shuffle (Roee, 10.12).
    return [`${he ? "לוח" : "Board"}: ${p.board}`, p.quotas && `${he ? "מכסות" : "Quotas"}: ${p.quotas}`, p.releases && `${he ? "גרסאות" : "Releases"}: ${p.releases}`, p.state && `${he ? "הערת HANDOFF (כתובה, עלולה להיות ישנה)" : "HANDOFF note (written, may be old)"}: \u2068${shortTitle(p.state, 200)}\u2069`].filter(Boolean).join("\n");
  }

  /** "What is next": the categories with the most open items and the first item of each, without the model. */
  private async nextText(he: boolean, all = false): Promise<string> {
    const p = (await this.context()).parts;
    const top = p.work.split("\n").slice(0, all ? 30 : 4).join("\n");
    return top ? `${he ? "הבא בתור, לפי קטגוריות (✅ בוצע ⬜ נשאר):" : "Next in line, by category (✅ done ⬜ open):"}\n${top}${all ? `\n${he ? "לוח" : "Board"}: ${p.board}` : ""}` : `${he ? T.noContext.he : T.noContext.en} ${p.board}`;
  }

  /** A question about the project: the small model answers from the whole pack; without it the status is the answer. */
  private async ask(ask: TaskChatAsk, text: string, he: boolean, onPartial?: (text: string) => void, signal?: AbortSignal): Promise<TaskChatAnswer> {
    const worker = he ? "מודל קטן על המעבד" : "Small model on the CPU";
    // Without the model (off, busy, paused while a game runs, too slow) the answer comes from the pack: a question about
    // categories gets the category list, anything else the status. Roee 10.12: "Working on it…" never ended while a game paused the model.
    const fallback = async (): Promise<TaskChatAnswer> => this.reply(ask, "ask", /קטגור|categor/i.test(text) ? await this.nextText(he, true) : await this.statusText(he), { worker: he ? "הקשר הפרויקט" : "Project context" });
    if (!this.deps.complete || this.deps.hasModel?.() === false || this.busy) return fallback();
    this.busy = true;
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ASK_MODEL_MS);
    const onAbort = (): void => stop.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const ctx = await this.context();
      const run = this.deps.complete([{ role: "system", content: `${ASK_SYSTEM}\n\nContext:\n${sliceFor(ctx, "ask")}` }, { role: "user", content: text.slice(0, 600) }], { maxTokens: 260, temperature: 0.2, ...(onPartial ? { onText: (s: string) => onPartial(s.replace(/[`*#]/g, "")) } : {}), signal: stop.signal });
      const timedOut = new Promise<string>((_, no) => stop.signal.addEventListener("abort", () => no(new Error("slow")), { once: true }));
      const raw = await Promise.race([run, timedOut]);
      const out = raw.replace(/[`*#]/g, "").replace(/\s*\n+\s*/g, " ").trim();
      return out ? this.reply(ask, "ask", out, { worker }) : fallback();
    } catch {
      return fallback();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.busy = false;
    }
  }
}

