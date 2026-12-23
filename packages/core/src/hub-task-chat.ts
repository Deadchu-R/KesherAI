/**
 * The PC's side of the hub's Task chat (shared/hub-task-chat.ts; Roee, 27.11): answers the owner's sealed messages with
 * the CPU pool's `chat` model, and applies a proposal only after the owner presses Apply.
 *
 * Gates, in order: the sender must be a paired phone or hub page (checked by the caller); an ask older than five minutes
 * is refused (a replayed one does nothing); at most {@link TASK_CHAT_LIMITS.perMinute} a minute; one model call at a time.
 * The model has no tools of its own: its text is mapped to the fixed action list (`parseModelReply`), and the proposal is
 * kept here by id. Apply runs the PC's own copy of the actions through the same functions as the hub page's buttons
 * (add task, Who does it, queue, take out of the queue, skip), re-checking each task's state first. Nothing the owner
 * typed or the model said is written to a log (only the op and counts).
 */
import { randomBytes } from "node:crypto";
import {
  TASK_CHAT_LIMITS,
  TASK_CHAT_SCHEMA,
  TASK_CHAT_SYSTEM,
  boardContext,
  boardHeadline,
  assignOfExecutor,
  classifyCategory,
  hasHebrewLetters,
  parseIntent,
  plainReport,
  shortTitle,
  summaryMessages,
  parseModelReply,
  partialReply,
  taskChatStale,
  type AssignResult,
  type AssignTo,
  type ChatBoardTask,
  type HubCommandAction,
  type InboxTaskView,
  type QuotaLine,
  type TaskChatAction,
  type TaskChatAnswer,
  type TaskChatAsk,
  type TaskChatIntent,
  type TaskChatLogRow,
  type TaskChatPriority,
  type TaskChatModelOffer,
} from "@kesher/shared";

/** What the chat reads and does (the same functions the connector and the hub page's commands use). */
export interface TaskChatDeps {
  /** The task inbox's tasks (oldest first). */
  inboxTasks?: () => Promise<InboxTaskView[]>;
  /**
   * A completion on the CPU pool's `chat` role; undefined when the pool is off or has no chat model on this PC. With
   * `signal`, aborting it stops the model (the asking page closed).
   */
  complete?: (messages: Array<{ role: "system" | "user" | "assistant"; content: string }>, o: { maxTokens: number; temperature: number; schema?: Record<string, unknown>; onText?: (soFar: string) => void; signal?: AbortSignal }) => Promise<string>;
  /** Whether a chat model is on this PC (so the page can say so before the model loads). */
  hasModel?: () => boolean;
  /** The model to offer when the chat model's file is not on this PC; undefined when it is there. Never downloads. */
  modelOffer?: () => Promise<TaskChatModelOffer | undefined>;
  /** Starts downloading that model. Called only for the owner's own tap (`getmodel`), never by the chat itself. */
  downloadModel?: () => Promise<void>;
  /** "+ Task" (inbox-runner.ts `add`). */
  addTask?: (t: { title: string; goal: string; executor: string; acceptance?: string; size?: string; kind?: string }) => Promise<InboxTaskView>;
  /** Lead chat: a research prompt in the Gemini queue (gemini-reader.ts `makePrompt`); returns its id. */
  addResearch?: (topic: string) => Promise<number>;
  /** Lead chat: takes a research prompt out of the queue again (for Undo; gemini-reader.ts `queueAction` "remove"). */
  removeResearch?: (id: number) => Promise<void>;
  /** Lead chat: one Kesher Companion command (`/api/companion/command`). */
  companion?: (command: "open" | "update" | "repair" | "restart" | "stop") => Promise<{ ok: boolean; text: string }>;
  /** A task's category by hand (inbox-runner.ts `setCategory`; "" goes back to the guess). */
  setCategory?: (taskId: string, category: string) => Promise<unknown>;
  /** A task's weight in the order (inbox-runner.ts `setPriority`; high = to the top). */
  setPriority?: (taskId: string, priority: TaskChatPriority) => Promise<unknown>;
  /** Takes a skipped task back (inbox-runner.ts `unskip`), for Undo of a skip. */
  unskip?: (taskId: string) => Promise<unknown>;
  /** The providers' room left, for "what is the quota" (the PC maps its quota report). */
  quotas?: () => Promise<QuotaLine[]>;
  /** Keeps the action log across restarts (a file on the PC); without it the log lives until the app closes. */
  logStore?: { load: () => Promise<TaskChatLogEntry[]>; save: (rows: TaskChatLogEntry[]) => Promise<void> };
  /** "Who does it" (task-assign.ts). */
  assign?: (taskId: string, to: AssignTo, confirm: boolean) => Promise<AssignResult>;
  /** Queue / take out / skip, as from the phone (hub-commands.ts). */
  inboxCommand?: (action: HubCommandAction, taskId: string, from: { id: string; kind: string }) => Promise<{ ok: boolean; text: string }>;
  /** One line to the app's log (never any text of the chat). */
  log?: (line: string) => void;
}

/**
 * A provider's quota report as one line of the plain status: its state and the smallest share left over its bars.
 *
 * @param q - The quota row (provider-quotas.ts).
 */
export function quotaLineOf(q: { name: string; state: QuotaLine["state"]; bars: ReadonlyArray<{ left?: number }> }): QuotaLine {
  const shares = q.bars.flatMap((b) => (typeof b.left === "number" ? [b.left] : []));
  return { name: q.name, state: q.state, ...(shares.length ? { left: Math.min(...shares) } : {}) };
}

/**
 * The inbox's tasks as the chat's context lists them (shared by the task chat and the lead chat).
 *
 * @param tasks - The inbox's tasks.
 */
export function boardTasksOf(tasks: readonly InboxTaskView[]): ChatBoardTask[] {
  return tasks.map((x) => ({ taskId: x.id, title: x.title, state: x.status === "waiting" && x.queued ? "queued" : x.status, executor: x.runBy, ...(x.lastFail?.note ? { why: x.lastFail.note } : {}), ...(x.category ? { category: x.category } : {}), ...(x.priority ? { priority: x.priority } : {}), ...(x.addedAt ? { addedAt: x.addedAt } : {}) }));
}

/** One step that reverses a change (kept in the action log for 24 hours). */
export type UndoStep =
  | { k: "skip" | "unskip" | "queue" | "unqueue"; taskId: string }
  | { k: "assign"; taskId: string; to: AssignTo }
  | { k: "category"; taskId: string; category: string }
  | { k: "priority"; taskId: string; priority: TaskChatPriority }
  | { k: "research"; id: number };

/** A row of the action log with the steps that undo it (the page only gets the {@link TaskChatLogRow} part). */
export interface TaskChatLogEntry extends Omit<TaskChatLogRow, "undoable"> {
  /** In the order they run; empty when the change cannot be undone (run, stop). */
  steps: UndoStep[];
}

/** What one action did: whether it worked, the words, and the steps that reverse it. */
interface RunResult {
  ok: boolean;
  text: string;
  undo?: UndoStep[];
}

/** A proposal kept for Apply. */
interface Kept {
  actions: TaskChatAction[];
  at: number;
  /** Closes tasks in bulk: Apply needs the owner's separate confirm. */
  destructive: boolean;
}

/**
 * Skip is the inbox's cancel of a task that has not started; stop is the same cancel on a running task (the inbox then
 * stops it and keeps its work so far). Run is the phone's Run. Each runs only after the owner pressed Apply.
 */
const COMMAND_OF: Record<"queue" | "unqueue" | "skip" | "run" | "stop", HubCommandAction> = { queue: "inbox-queue", unqueue: "inbox-unqueue", skip: "inbox-cancel", run: "inbox-run", stop: "inbox-cancel" };

/** Hebrew titles per model call, and how many are kept. */
const TITLES_PER_CALL = 8;
const TITLE_CACHE = 400;

/** The sender as the inbox records it. */
const FROM = { id: "task-chat", kind: "hub-chat" };

/** The words of a refusal (short; the page shows them as they are). */
const REASON = {
  stale: "This message is too old. Send it again.",
  rate: "Too many messages. Wait a minute.",
  busy: "The small model is still answering. Wait a moment.",
  noModel: "No small chat model on this PC. Settings › CPU models.",
  noDownload: "The download did not start. See Downloads on the PC.",
  noInbox: "This PC has no task inbox.",
  gone: "That proposal is no longer waiting (it expired or was used).",
  failed: "The small model did not answer. Try again.",
  confirm: "This closes several tasks. Confirm it with the separate button.",
  noUndo: "Nothing to undo (changes can be undone for 24 hours).",
} as const;

/** More skips than this in one proposal count as a bulk close (explicit confirm). */
const BULK_SKIPS = 2;

/** Whether a proposal closes tasks in bulk. */
function closesMany(actions: readonly TaskChatAction[]): boolean {
  return actions.filter((a) => a.op === "skip").length > BULK_SKIPS;
}

/** One action in a few words, for the action log. */
function actionLabel(a: TaskChatAction): string {
  const t = `"${shortTitle(a.title, 40)}"`;
  switch (a.op) {
    case "add": return `add ${t}`;
    case "split": return `split ${t} into ${a.parts.length}`;
    case "assign": return `${t} -> ${a.to}`;
    case "category": return `${t} category ${a.category}`;
    case "priority": return `${t} priority ${a.priority}`;
    case "research": return `research ${t}`;
    case "companion": return `companion ${a.command}`;
    default: return `${a.op} ${t}`;
  }
}

/**
 * Answers the Task chat's messages on one PC.
 */
export class TaskChatDesk {
  private readonly proposals = new Map<string, Kept>();
  private readonly recent: number[] = [];
  private busy = false;

  /**
   * @param deps - The inbox, the CPU pool's chat model and the actions.
   * @param now - The clock (ms; a fake in tests).
   */
  constructor(
    private readonly deps: TaskChatDeps,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * One ask from the owner's page. The caller has checked the sender is a paired phone or hub page.
   *
   * @param ask - The ask (checked by parseTaskChatAsk).
   * @param onPartial - Gets the model's reply so far while it writes (a message only; the caller paces and sends it).
   * @param signal - Aborted when the asking page closed: the model stops writing (a message only).
   * @returns The answer to seal back.
   */
  async handle(ask: TaskChatAsk, onPartial?: (text: string) => void, signal?: AbortSignal): Promise<TaskChatAnswer> {
    const t = this.now();
    if (taskChatStale(ask.at, t)) return this.no(ask, REASON.stale);
    while (this.recent.length && t - this.recent[0]! > 60_000) this.recent.shift();
    if (this.recent.length >= TASK_CHAT_LIMITS.perMinute) return this.no(ask, REASON.rate);
    this.recent.push(t);
    this.forget(t);
    if (ask.op === "cancel") {
      this.proposals.delete(ask.proposalId ?? "");
      return { chatId: ask.chatId, kind: "cancelled", text: "OK", ...(ask.proposalId ? { proposalId: ask.proposalId } : {}) };
    }
    if (ask.op === "apply") return this.apply(ask);
    if (ask.op === "undo") return this.undo(ask);
    if (ask.op === "log") return { chatId: ask.chatId, kind: "log", text: "log", log: await this.rows() };
    if (ask.op === "status") return this.status(ask);
    if (ask.op === "summary") return this.summary(ask);
    if (ask.op === "getmodel") return this.getModel(ask);
    return this.say(ask, onPartial, signal);
  }

  /** A refusal. */
  private no(ask: TaskChatAsk, text: string): TaskChatAnswer {
    this.deps.log?.(`Task chat: ${ask.op} -> refused`);
    return { chatId: ask.chatId, kind: "refused", text };
  }

  /** A refusal for a missing model: with the offer to download it when its file is not on the PC. */
  private async noModel(ask: TaskChatAsk, text: string): Promise<TaskChatAnswer> {
    const offer = await this.deps.modelOffer?.().catch(() => undefined);
    return offer ? { ...this.no(ask, REASON.noModel), getModel: offer } : this.no(ask, text);
  }

  /** The owner tapped "Download": starts it (only while the model is really missing). */
  private async getModel(ask: TaskChatAsk): Promise<TaskChatAnswer> {
    const offer = await this.deps.modelOffer?.().catch(() => undefined);
    if (!offer || !this.deps.downloadModel) return this.no(ask, REASON.noDownload);
    try {
      await this.deps.downloadModel();
    } catch {
      return this.no(ask, REASON.noDownload);
    }
    this.deps.log?.("Task chat: model download started");
    return { chatId: ask.chatId, kind: "reply", text: `Downloading ${offer.name} on the PC. Send your message again when it is done.` };
  }

  /** Drops proposals past their time and the oldest beyond the cap. */
  private forget(t: number): void {
    for (const [id, p] of this.proposals) if (t - p.at > TASK_CHAT_LIMITS.keepMs) this.proposals.delete(id);
    while (this.proposals.size > TASK_CHAT_LIMITS.keepProposals) this.proposals.delete(this.proposals.keys().next().value as string);
  }

  /** The inbox's tasks as the chat's context lists them. */
  private async board(): Promise<ChatBoardTask[]> {
    return boardTasksOf((await this.deps.inboxTasks?.()) ?? []);
  }

  /** Short Hebrew titles already made, by task id and title (kept for the session; at most {@link TITLE_CACHE} of them). */
  private readonly titles = new Map<string, string>();

  /** The title to show for a task: its cached Hebrew one, or its own cut at a word. */
  private titleOf(t: ChatBoardTask, he: boolean): string {
    return (he && this.titles.get(`${t.taskId}:${t.title}`)) || shortTitle(t.title, 40);
  }

  /**
   * Makes short Hebrew titles for the tasks that have none yet (one model call for all of them) and keeps them. Does
   * nothing when there is no model, it is busy, or every title is Hebrew or cached already. Never throws.
   *
   * @param limitMs - Gives up after this long (the instant answer must not wait for long).
   */
  private async translate(tasks: readonly ChatBoardTask[], limitMs: number): Promise<void> {
    const need = tasks.filter((t) => !hasHebrewLetters(t.title) && !this.titles.has(`${t.taskId}:${t.title}`)).slice(0, TITLES_PER_CALL);
    if (!need.length || !this.deps.complete || this.deps.hasModel?.() === false || this.busy) return;
    this.busy = true;
    try {
      const raw = await Promise.race([
        this.deps.complete(
          [
            { role: "system", content: "Translate each task title into a short Hebrew title of at most 6 words. Keep names of products and files in English. Reply with ONE JSON object: {\"titles\":[...]} with exactly one Hebrew title per input line, in order." },
            { role: "user", content: need.map((t, i) => `${i + 1}. ${shortTitle(t.title, 120)}`).join("\n") },
          ],
          { maxTokens: 60 * need.length, temperature: 0, schema: { type: "object", properties: { titles: { type: "array", maxItems: TITLES_PER_CALL, items: { type: "string", maxLength: 60 } } }, required: ["titles"] } },
        ),
        new Promise<string>((r) => setTimeout(() => r(""), limitMs)),
      ]);
      const out = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1) || "{}") as { titles?: unknown }).titles;
      if (!Array.isArray(out)) return;
      need.forEach((t, i) => {
        const h = typeof out[i] === "string" ? shortTitle(out[i] as string, 40) : "";
        if (h && hasHebrewLetters(h)) this.titles.set(`${t.taskId}:${t.title}`, h);
      });
      while (this.titles.size > TITLE_CACHE) this.titles.delete(this.titles.keys().next().value as string);
    } catch {
      // the original titles stay
    } finally {
      this.busy = false;
    }
  }

  /**
   * The "What runs now?" chip: an instant first line (counts, and the task that runs with a short Hebrew title), built
   * from the board. Works while the model is busy or off; the running task's title is translated first when the model
   * is free (a few seconds at most, once: it is cached).
   */
  private async status(ask: TaskChatAsk): Promise<TaskChatAnswer> {
    if (!this.deps.inboxTasks) return this.no(ask, REASON.noInbox);
    this.deps.log?.("Task chat: status");
    const he = ask.lang === "he";
    const board = await this.board();
    if (he) await this.translate(board.filter((t) => t.state === "running").slice(0, 2), 3000);
    return { chatId: ask.chatId, kind: "reply", text: boardHeadline(board, he, (t) => this.titleOf(t, he)) };
  }

  /**
   * The second part of "What runs now?": the small model's short natural summary (what matters, what is stuck, why
   * tasks failed, grouped). When the model is busy or off there is nothing to add: a quiet `cancelled` answer that the
   * pages do not show.
   */
  private async summary(ask: TaskChatAsk): Promise<TaskChatAnswer> {
    const quiet: TaskChatAnswer = { chatId: ask.chatId, kind: "cancelled", text: "-" };
    if (!this.deps.inboxTasks || !this.deps.complete || this.deps.hasModel?.() === false) return quiet;
    // The instant line may still be translating a title (the hub page asks for both at once): wait for it a little.
    for (let i = 0; this.busy && i < 40; i++) await new Promise((r) => setTimeout(r, 150));
    if (this.busy) return quiet;
    const he = ask.lang === "he";
    const board = await this.board();
    if (!board.some((t) => !["done", "skipped", "declined"].includes(t.state))) return quiet;
    const open = board.filter((t) => !["done", "skipped", "declined"].includes(t.state));
    if (he) await this.translate([...open.filter((t) => t.state === "running"), ...open.filter((t) => t.state === "failed" || t.state === "partial" || t.state === "needs-approval")].slice(0, TITLES_PER_CALL), 8000);
    if (this.busy) return quiet;
    this.busy = true;
    try {
      const raw = await this.deps.complete(summaryMessages(board, he, (t) => this.titleOf(t, he)), { maxTokens: 220, temperature: 0.3 });
      const text = shortTitle(raw.replace(/[`*#]/g, "").replace(/\s*\n+\s*/g, " "), TASK_CHAT_LIMITS.replyChars);
      this.deps.log?.("Task chat: summary");
      return text ? { chatId: ask.chatId, kind: "reply", text } : quiet;
    } catch {
      return quiet;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Keeps a proposal the lead chat built (its own actions, shown as the same confirm card) and answers with it.
   *
   * @param ask - The ask it answers.
   * @param text - The words above the card.
   * @param actions - The changes to confirm.
   */
  proposeActions(ask: TaskChatAsk, text: string, actions: TaskChatAction[]): TaskChatAnswer {
    return this.propose(ask, text, actions, false);
  }

  /** Keeps a proposal for Apply and answers with it. */
  private propose(ask: TaskChatAsk, text: string, actions: TaskChatAction[], destructive: boolean): TaskChatAnswer {
    const id = randomBytes(9).toString("base64url");
    this.proposals.set(id, { actions, at: this.now(), destructive });
    return { chatId: ask.chatId, kind: "reply", text, proposal: { id, actions, ...(destructive ? { destructive: true } : {}) } };
  }

  /** The providers' room, or none when the PC reports nothing. */
  private async quotaLines(): Promise<QuotaLine[]> {
    return (await this.deps.quotas?.().catch(() => undefined)) ?? [];
  }

  /**
   * A message. The sentences the rules in `parseIntent` read (move to the top, change category, give to, close
   * duplicates, stuck, status, undo) are answered here without the model, so they work while it is busy or off. A new
   * task is filled in by the model (title, goal, acceptance, category, size, who does it); without the model the PC
   * builds a plain task from the sentence. Anything else goes to the model, which only proposes.
   */
  private async say(ask: TaskChatAsk, onPartial?: (text: string) => void, signal?: AbortSignal): Promise<TaskChatAnswer> {
    if (!this.deps.inboxTasks) return this.no(ask, REASON.noInbox);
    const board = await this.board();
    const he = hasHebrewLetters(ask.text ?? "");
    const intent: TaskChatIntent | undefined = parseIntent(ask.text ?? "", board, this.now());
    if (intent) this.deps.log?.(`Task chat: instant ${intent.kind}`);
    if (intent?.kind === "reply") return { chatId: ask.chatId, kind: "reply", text: intent.text };
    if (intent?.kind === "proposal") return this.propose(ask, intent.text, intent.actions, intent.destructive);
    if (intent?.kind === "report") return { chatId: ask.chatId, kind: "reply", text: plainReport(board, intent.what === "today" || intent.what === "quota" ? await this.quotaLines() : [], he, intent.what) };
    if (intent?.kind === "undo") return this.undo(ask);
    if (intent?.kind === "log") return { chatId: ask.chatId, kind: "log", text: "log", log: await this.rows() };
    const plainAdd = (title: string): TaskChatAnswer => {
      const action: TaskChatAction = { op: "add", title: shortTitle(title, TASK_CHAT_LIMITS.newTitleChars), goal: title.slice(0, TASK_CHAT_LIMITS.newGoalChars), category: classifyCategory({ title }), executor: "auto" };
      return this.propose(ask, he ? "משימה חדשה (בלי מודל: כותרת וקטגוריה לפי המילים)." : "New task (no model: title and category from the words).", [action], false);
    };
    if (!this.deps.complete || this.deps.hasModel?.() === false) return intent?.kind === "add" ? plainAdd(intent.title) : this.noModel(ask, REASON.noModel);
    if (this.busy) return intent?.kind === "add" ? plainAdd(intent.title) : this.no(ask, REASON.busy);
    this.busy = true;
    try {
      const ctx = boardContext(board, ask.text);
      let raw: string;
      try {
        raw = await this.deps.complete(
          [
            { role: "system", content: `${TASK_CHAT_SYSTEM}\n\nBoard (number | title | executor | state):\n${ctx.text}` },
            { role: "user", content: ask.text ?? "" },
          ],
          { maxTokens: TASK_CHAT_LIMITS.maxTokens, temperature: 0.2, schema: TASK_CHAT_SCHEMA as unknown as Record<string, unknown>, ...(onPartial ? { onText: (s: string) => { const r = partialReply(s); if (r) onPartial(r); } } : {}), ...(signal ? { signal } : {}) },
        );
      } catch {
        return intent?.kind === "add" ? plainAdd(intent.title) : this.noModel(ask, REASON.failed);
      }
      const r = parseModelReply(raw, ctx.tasks);
      this.deps.log?.(`Task chat: say -> ${r.ok ? `${r.actions.length} proposed, ${r.refused} refused` : "unreadable"}`);
      if (!r.ok) return intent?.kind === "add" ? plainAdd(intent.title) : { chatId: ask.chatId, kind: "reply", text: REASON.failed };
      const text = r.reply || (r.actions.length ? "OK" : "…");
      if (!r.actions.length) return intent?.kind === "add" ? plainAdd(intent.title) : { chatId: ask.chatId, kind: "reply", text };
      return this.propose(ask, text, r.actions, closesMany(r.actions));
    } finally {
      this.busy = false;
    }
  }

  /** The action log, loaded once from the store, without rows older than 24 hours. */
  private async entries(): Promise<TaskChatLogEntry[]> {
    if (!this.log) this.log = (await this.deps.logStore?.load().catch(() => undefined)) ?? [];
    const cutoff = this.now() - TASK_CHAT_LIMITS.undoMs;
    this.log = this.log.filter((e) => e.at >= cutoff).slice(-TASK_CHAT_LIMITS.logRows);
    return this.log;
  }
  private log?: TaskChatLogEntry[];

  /** The log as the page gets it: newest first, without the undo steps. */
  private async rows(): Promise<TaskChatLogRow[]> {
    return [...(await this.entries())].reverse().map((e) => ({ id: e.id, at: e.at, text: e.text, undoable: !e.undone && e.steps.length > 0, ...(e.undone ? { undone: true } : {}) }));
  }

  /** Writes one applied proposal to the log. */
  private async record(actions: readonly TaskChatAction[], steps: UndoStep[]): Promise<void> {
    const list = await this.entries();
    const text = actions.slice(0, 3).map(actionLabel).join("; ") + (actions.length > 3 ? ` +${actions.length - 3}` : "");
    list.push({ id: randomBytes(6).toString("base64url"), at: this.now(), text: text.slice(0, 200), steps });
    await this.deps.logStore?.save(list).catch(() => undefined);
  }

  /** Undo: runs the reversing steps of one log row (the newest that can still be undone, or the one named). */
  private async undo(ask: TaskChatAsk): Promise<TaskChatAnswer> {
    const list = await this.entries();
    const e = ask.logId ? list.find((x) => x.id === ask.logId) : [...list].reverse().find((x) => !x.undone && x.steps.length);
    if (!e || e.undone || !e.steps.length) return this.no(ask, REASON.noUndo);
    e.undone = true;
    let done = 0;
    let failed = 0;
    for (const st of e.steps) {
      const r = await this.undoStep(st).catch(() => false);
      if (r) done++;
      else failed++;
    }
    await this.deps.logStore?.save(list).catch(() => undefined);
    this.deps.log?.(`Task chat: undo -> ${done} done, ${failed} failed`);
    return { chatId: ask.chatId, kind: "undone", text: failed ? `${done}/${done + failed}` : `${done}/${done}`, done, failed };
  }

  /** One reversing step. */
  private async undoStep(st: UndoStep): Promise<boolean> {
    switch (st.k) {
      case "skip":
        return (await this.deps.inboxCommand?.("inbox-cancel", st.taskId, FROM))?.ok === true;
      case "unskip":
        if (!this.deps.unskip) return false;
        await this.deps.unskip(st.taskId);
        return true;
      case "queue":
        return (await this.deps.inboxCommand?.("inbox-queue", st.taskId, FROM))?.ok === true;
      case "unqueue":
        return (await this.deps.inboxCommand?.("inbox-unqueue", st.taskId, FROM))?.ok === true;
      case "assign":
        return (await this.deps.assign?.(st.taskId, st.to, false))?.ok === true;
      case "category":
        if (!this.deps.setCategory) return false;
        await this.deps.setCategory(st.taskId, st.category);
        return true;
      case "priority":
        if (!this.deps.setPriority) return false;
        await this.deps.setPriority(st.taskId, st.priority);
        return true;
      case "research":
        if (!this.deps.removeResearch) return false;
        await this.deps.removeResearch(st.id);
        return true;
    }
  }

  /**
   * Apply: runs the PC's own copy of a proposal, once, each step checked against the inbox as it is now. A proposal that
   * closes tasks in bulk needs `confirmBulk` (the page's separate button) and stays kept when it is missing. Every
   * applied change goes to the action log with the steps that undo it.
   */
  private async apply(ask: TaskChatAsk): Promise<TaskChatAnswer> {
    const id = ask.proposalId ?? "";
    const kept = this.proposals.get(id);
    if (kept?.destructive && ask.confirmBulk !== true) return this.no(ask, REASON.confirm);
    // Used at once: a second Apply (a double tap, a replay) finds nothing.
    this.proposals.delete(id);
    if (!kept) return this.no(ask, REASON.gone);
    let done = 0;
    let failed = 0;
    const why: string[] = [];
    const undo: UndoStep[] = [];
    const worked: TaskChatAction[] = [];
    for (const a of kept.actions) {
      const r: RunResult = await this.run(a).catch((e: Error) => ({ ok: false, text: e.message || "It did not work." }));
      if (r.ok) {
        done++;
        worked.push(a);
        // Reversed in the opposite order of what was done.
        undo.unshift(...(r.undo ?? []));
      } else {
        failed++;
        if (why.length < 2) why.push(r.text.slice(0, 120));
      }
    }
    if (worked.length) await this.record(worked, undo);
    this.deps.log?.(`Task chat: apply -> ${done} done, ${failed} failed`);
    const text = failed ? `${done}/${done + failed}. ${why.join(" ")}` : `${done}/${done}`;
    return { chatId: ask.chatId, kind: "applied", text, proposalId: id, done, failed };
  }

  /** One action, after checking the task is still in a state it fits; with the steps that reverse it. */
  private async run(a: TaskChatAction): Promise<RunResult> {
    if (a.op === "research") {
      if (!this.deps.addResearch) return { ok: false, text: "This PC has no research queue." };
      const id = await this.deps.addResearch(a.topic);
      return { ok: true, text: "research", undo: [{ k: "research", id }] };
    }
    if (a.op === "companion") {
      if (!this.deps.companion) return { ok: false, text: "Kesher Companion is not available on this PC." };
      return this.deps.companion(a.command);
    }
    if (a.op === "add") {
      const r = await this.add(a.title, a.goal, a.executor, a.acceptance, a.size, a.category, a.kind);
      return r.ok && r.id ? { ok: true, text: r.text, undo: [{ k: "skip", taskId: r.id }] } : r;
    }
    const now = (await this.board()).find((t) => t.taskId === a.taskId);
    if (!now) return { ok: false, text: "The task is gone." };
    if (a.op === "assign") {
      if (!this.deps.assign) return { ok: false, text: "This PC cannot give tasks to others yet." };
      const was = assignOfExecutor(now.executor);
      // confirm=false: a running or finished task asks first, and the chat never says yes for the owner.
      const r = await this.deps.assign(a.taskId, a.to, false);
      return r.ok && was ? { ...r, undo: [{ k: "assign", taskId: a.taskId, to: was }] } : r;
    }
    if (a.op === "category") {
      if (!this.deps.setCategory) return { ok: false, text: "This PC cannot change categories yet." };
      await this.deps.setCategory(a.taskId, a.category);
      return { ok: true, text: "category", undo: [{ k: "category", taskId: a.taskId, category: now.category ?? "" }] };
    }
    if (a.op === "priority") {
      if (!this.deps.setPriority) return { ok: false, text: "This PC cannot change the order yet." };
      await this.deps.setPriority(a.taskId, a.priority);
      return { ok: true, text: "priority", undo: [{ k: "priority", taskId: a.taskId, priority: now.priority ?? "normal" }] };
    }
    if (!this.deps.inboxCommand) return { ok: false, text: REASON.noInbox };
    if (a.op === "split") {
      if (now.state === "running") return { ok: false, text: "It started running." };
      // Parts first, then the original: a failure to add leaves the original as it was. A part that waits for an
      // earlier one says so in its goal (the dispatcher runs the oldest first, so the order of the parts is kept).
      const made: Array<{ id?: string; title: string }> = [];
      const undo: UndoStep[] = [];
      for (const [i, p] of a.parts.entries()) {
        const dep = p.after && made[p.after - 1] ? `\n\nDepends on part ${p.after}: "${made[p.after - 1]!.title}". Do that one first.` : "";
        const r = await this.add(p.title, `${p.goal ?? p.title}${dep}`, a.executor);
        if (!r.ok) return r;
        made[i] = { title: p.title, ...(r.id ? { id: r.id } : {}) };
        if (r.id) undo.push({ k: "skip", taskId: r.id });
      }
      const r = await this.deps.inboxCommand("inbox-cancel", a.taskId, FROM);
      return r.ok ? { ...r, undo: [...undo, { k: "unskip", taskId: a.taskId }] } : r;
    }
    if (a.op === "stop") return now.state === "running" ? this.deps.inboxCommand(COMMAND_OF.stop, a.taskId, FROM) : { ok: false, text: "It is not running now." };
    if (now.state === "running") return { ok: false, text: "It is running now." };
    const r = await this.deps.inboxCommand(COMMAND_OF[a.op], a.taskId, FROM);
    if (!r.ok || a.op === "run") return r;
    // Reverse of: queue -> take out; take out -> queue; skip -> bring back (and back into the queue when it was queued).
    const back: UndoStep[] = a.op === "queue" ? [{ k: "unqueue", taskId: a.taskId }] : a.op === "unqueue" ? [{ k: "queue", taskId: a.taskId }] : [{ k: "unskip", taskId: a.taskId }, ...(now.state === "queued" ? [{ k: "queue" as const, taskId: a.taskId }] : [])];
    return { ...r, undo: back };
  }

  /** A new task through the inbox's own "+ Task", then its category when one was chosen. */
  private async add(title: string, goal: string | undefined, executor: string, acceptance?: string, size?: string, category?: string, kind?: string): Promise<RunResult & { id?: string }> {
    if (!this.deps.addTask) return { ok: false, text: REASON.noInbox };
    const t = await this.deps.addTask({ title, goal: goal ?? title, executor, ...(acceptance ? { acceptance } : {}), ...(size ? { size } : {}), ...(kind ? { kind } : {}) });
    if (category && this.deps.setCategory) await this.deps.setCategory(t.id, category).catch(() => undefined);
    return { ok: true, text: "added", ...(t.id ? { id: t.id } : {}) };
  }
}
