/**
 * Stage 2 of the Companion: chat with Claude Code from the phone (or any page) while KesherAI is closed.
 *
 * One message = one fresh short `claude -p` run in an approved folder ({@link ClaudeCliRunner}), with a small rolling
 * handoff of the earlier talk ({@link HandoffManager}). The run may only read (`Read`, `Grep`, `Glob`, `LS`). When
 * Claude wants to write or run a command, the CLI refuses and says so; that becomes a pending Approve/Deny card on the
 * phone. Approving continues the same session with that one action allowed (`--resume`). A shell command or an unknown
 * tool is high risk: the phone shows three numbers and the right one appears on the PC (tray notice, same idea as
 * KesherAI's number match), so a stolen phone session alone cannot run commands. Everything is reached through the
 * Companion's commands (`chat`, `chat-state`, `chat-approve`, `chat-stop`, `folders`), so the phone, the page and Claude
 * (MCP) use the same code.
 *
 * Quick-chat hotkey (design hook, not wired): a global hotkey needs a native window or `RegisterHotKey`, which the
 * Companion does not ship yet. The hook is `ChatService.handle("chat", { text })` over the local API, so a future
 * overlay is only a window that opens `http://127.0.0.1:<port>/#k=<one-time ticket>` and calls it. Work list: stage 2 hotkey.
 */
import { randomInt, randomUUID } from "node:crypto";
import type { ClaudeCliRunner, Denial, RunOutcome } from "./claude-cli.js";
import type { FolderBook, FolderCheck, HandoffManager } from "./handoff.js";
import type { ChatPending, ChatProgress, ChatState, CommandResult, Say } from "./types.js";

/** Tools that run without asking: they only read. */
export const READ_ONLY_TOOLS = ["Read", "Grep", "Glob", "LS"] as const;
/** Tools that write files: asked once each, medium risk. */
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const MAX_TEXT = 4000;
const MAX_PROGRESS = 12;
/** A pending question the person never answered is dropped after this long (ms). */
const PENDING_TTL_MS = 15 * 60_000;

const say = (en: string, he: string): Say => ({ en, he });

/** What the chat needs. */
export interface ChatDeps {
  runner: Pick<ClaudeCliRunner, "run">;
  handoff: Pick<HandoffManager, "record" | "render">;
  folders: Pick<FolderBook, "add" | "remove" | "list" | "allows">;
  /** Shows a notice on the PC (the tray balloon): used for the number of a high-risk approval. */
  notify: (say: Say) => void;
  now?: () => number;
  /** Random whole number in [min, max) (tests give a fixed one). */
  random?: (min: number, max: number) => number;
  /** Hard limit for one run (ms, default 10 minutes). */
  timeoutMs?: number;
}

interface PendingCtx {
  pending: ChatPending;
  code?: number;
  at: number;
  folder: string;
  text: string;
  sessionId: string;
  rule: string;
}

/**
 * The exact allow rule for one denied action, or undefined when it cannot be made safely (a command with brackets or
 * line breaks could turn an exact rule into a wider one).
 */
export function allowRule(d: Denial): string | undefined {
  if (d.tool === "Bash") return d.command && !/[()\n\r]/.test(d.command) && d.command.length <= 300 ? `Bash(${d.command})` : undefined;
  return /^[A-Za-z_][\w-]{0,39}$/.test(d.tool) ? d.tool : undefined;
}

const folderReason = (r: Extract<FolderCheck, { ok: false }>["reason"]): Say =>
  ({
    "not-absolute": say("Send the full folder path.", "שלחו את הנתיב המלא של התיקייה."),
    root: say("A whole drive or the home folder is too wide; pick a project folder.", "כונן שלם או תיקיית הבית רחבים מדי; בחרו תיקיית פרויקט."),
    "claude-dir": say("Folders of Claude's own settings are never allowed.", "תיקיות ההגדרות של Claude אסורות תמיד."),
    missing: say("That folder does not exist on this PC.", "התיקייה לא קיימת במחשב."),
    "too-many": say("Eight folders at most; remove one first.", "עד שמונה תיקיות; הסירו אחת קודם."),
  })[r];

/** The chat: one message at a time, with the approvals in between. */
export class ChatService {
  private busy = false;
  private folder: string | undefined;
  private progress: ChatProgress[] = [];
  private reply: string | undefined;
  private error: Say | undefined;
  private ctx: PendingCtx | undefined;
  private abort: AbortController | undefined;
  private readonly now: () => number;
  private readonly random: (min: number, max: number) => number;

  /** @param d - What the chat needs. */
  constructor(private readonly d: ChatDeps) {
    this.now = d.now ?? Date.now;
    this.random = d.random ?? randomInt;
  }

  /** The state the phone shows. */
  async state(): Promise<ChatState> {
    if (this.ctx && this.now() - this.ctx.at > PENDING_TTL_MS) this.ctx = undefined;
    return {
      busy: this.busy,
      folders: await this.d.folders.list(),
      ...(this.folder ? { folder: this.folder } : {}),
      progress: this.progress,
      ...(this.reply !== undefined ? { reply: this.reply } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(this.ctx ? { pending: this.ctx.pending } : {}),
    };
  }

  /**
   * Runs one of the chat commands.
   *
   * @param name - `chat`, `chat-state`, `chat-approve`, `chat-stop` or `folders`.
   * @param arg - The command's argument (an object; see each command).
   */
  async handle(name: string, arg: unknown): Promise<CommandResult> {
    const a = (typeof arg === "object" && arg !== null ? arg : {}) as Record<string, unknown>;
    const done = async (ok: boolean, s: Say): Promise<CommandResult> => ({ ok, say: s, chat: await this.state() });
    switch (name) {
      case "chat-state":
        return done(true, say("Chat state read.", "מצב הצ'אט נקרא."));
      case "folders": {
        if (typeof a.add === "string") {
          const r = await this.d.folders.add(a.add.slice(0, 500));
          return r.ok ? done(true, say("Folder approved.", "התיקייה אושרה.")) : done(false, folderReason(r.reason));
        }
        if (typeof a.remove === "string") {
          await this.d.folders.remove(a.remove.slice(0, 500));
          return done(true, say("Folder removed.", "התיקייה הוסרה."));
        }
        return done(true, say("Folders read.", "התיקיות נקראו."));
      }
      case "chat-stop":
        this.abort?.abort();
        this.ctx = undefined;
        return done(true, say("Stopped.", "נעצר."));
      case "chat": {
        const text = typeof a.text === "string" ? a.text.trim().slice(0, MAX_TEXT) : "";
        if (!text) return done(false, say("Write a message first.", "כתבו הודעה קודם."));
        if (this.busy) return done(false, say("Claude is still working on the last message.", "Claude עדיין עובד על ההודעה הקודמת."));
        const folders = await this.d.folders.list();
        const folder = typeof a.folder === "string" ? a.folder : folders[0];
        if (!folder || !(await this.d.folders.allows(folder))) return done(false, say("Approve a folder first (Folders).", "אשרו תיקייה קודם (תיקיות)."));
        this.ctx = undefined;
        this.begin(folder, text, [...READ_ONLY_TOOLS], undefined);
        return done(true, say("Sent to Claude Code.", "נשלח ל-Claude Code."));
      }
      case "chat-approve":
        return this.approve(a);
      default:
        return done(false, say("Unknown chat command.", "פקודת צ'אט לא מוכרת."));
    }
  }

  /** The person answered the card. */
  private async approve(a: Record<string, unknown>): Promise<CommandResult> {
    const done = async (ok: boolean, s: Say): Promise<CommandResult> => ({ ok, say: s, chat: await this.state() });
    const c = this.ctx;
    if (!c || c.pending.id !== a.id || this.now() - c.at > PENDING_TTL_MS) {
      this.ctx = undefined;
      return done(false, say("That question is no longer open.", "השאלה כבר לא פתוחה."));
    }
    if (a.allow !== true) {
      this.ctx = undefined;
      this.reply = undefined;
      this.error = say("You denied the action; nothing was changed.", "דחיתם את הפעולה; שום דבר לא שונה.");
      return done(true, say("Denied.", "נדחה."));
    }
    // The number match: one wrong pick cancels the question, so the numbers cannot be guessed one by one.
    if (c.code !== undefined && a.code !== c.code) {
      this.ctx = undefined;
      this.error = say("Wrong number: the action was cancelled.", "מספר שגוי: הפעולה בוטלה.");
      return done(false, say("Wrong number; cancelled.", "מספר שגוי; בוטל."));
    }
    this.ctx = undefined;
    this.begin(c.folder, c.text, [...READ_ONLY_TOOLS, c.rule], c.sessionId);
    return done(true, say("Approved; continuing.", "אושר; ממשיך."));
  }

  /** Starts a run in the background; the phone reads the progress with `chat-state`. */
  private begin(folder: string, text: string, tools: string[], resume: string | undefined): void {
    this.busy = true;
    this.folder = folder;
    this.progress = [];
    this.reply = undefined;
    this.error = undefined;
    this.abort = new AbortController();
    void this.work(folder, text, tools, resume, this.abort.signal).catch((err) => {
      this.error = say(`Failed: ${(err as Error).message}`, `נכשל: ${(err as Error).message}`);
    }).finally(() => {
      this.busy = false;
    });
  }

  private async work(folder: string, text: string, tools: string[], resume: string | undefined, signal: AbortSignal): Promise<void> {
    const handoff = resume ? "" : await this.d.handoff.render(folder);
    const out: RunOutcome = await this.d.runner.run({
      prompt: resume ? "The user approved the action you asked for. Continue." : text,
      cwd: folder,
      allowedTools: tools,
      ...(handoff ? { appendSystemPrompt: handoff } : {}),
      ...(resume ? { resume } : {}),
      timeoutMs: this.d.timeoutMs ?? 10 * 60_000,
      signal,
      onEvent: (e) => {
        this.progress = [...this.progress, { kind: e.kind, text: e.kind === "tool" ? (e.summary ? `${e.tool}: ${e.summary}` : e.tool) : e.text }].slice(-MAX_PROGRESS);
      },
    });
    if (out.aborted) return void (this.error = say("Stopped.", "נעצר."));
    if (out.timedOut) return void (this.error = say("Claude took too long; it was stopped.", "Claude לקח יותר מדי זמן; הוא נעצר."));
    const denial = out.denials[0];
    if (denial && out.sessionId) return this.ask(folder, text, out.sessionId, denial);
    if (!out.ok) return void (this.error = say(`Claude Code did not finish: ${out.error ?? out.result}`.slice(0, 300), `Claude Code לא סיים: ${out.error ?? out.result}`.slice(0, 300)));
    this.reply = out.result;
    await this.d.handoff.record(folder, text, out.result).catch(() => undefined);
  }

  /** Claude wanted something it may not do alone: make the Approve/Deny card. */
  private ask(folder: string, text: string, sessionId: string, denial: Denial): void {
    const rule = allowRule(denial);
    if (!rule) {
      this.error = say("Claude wanted to run a command that is too complex to approve safely; run it yourself.", "Claude רצה להריץ פקודה מורכבת מדי לאישור בטוח; הריצו אותה בעצמכם.");
      return;
    }
    const high = !WRITE_TOOLS.has(denial.tool);
    const pending: ChatPending = { id: randomUUID(), tool: denial.tool, summary: denial.summary, risk: high ? "high" : "medium" };
    let code: number | undefined;
    if (high) {
      code = this.random(10, 100);
      const set = new Set<number>([code]);
      for (let tries = 0; set.size < 3 && tries < 20; tries++) set.add(this.random(10, 100));
      // (A broken random source still gives three different numbers.)
      for (let n = 10; set.size < 3; n++) set.add(n === code ? 99 : n);
      pending.choices = [...set].sort(() => this.random(0, 2) - 0.5);
      this.d.notify(say(`Claude Code wants to run: ${denial.summary}. On the phone pick ${code}.`, `Claude Code רוצה להריץ: ${denial.summary}. בטלפון בחרו ${code}.`));
    }
    this.ctx = { pending, ...(code !== undefined ? { code } : {}), at: this.now(), folder, text, sessionId, rule };
  }
}
