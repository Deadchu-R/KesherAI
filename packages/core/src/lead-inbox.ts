/**
 * The two-way channel between the lead chat and the Claude lead (Roee, 2.12). The lead chat puts what it cannot or should
 * not decide itself "for Claude" (a question, a decision, a task that is too big, a task that failed on most providers);
 * Claude reads it through the MCP tool `kesher_lead_inbox` and answers with `kesher_lead_reply`, which shows as a "Claude"
 * card in the lead chat. Kept in a small JSON file (at most {@link LeadInbox.MAX} items, oldest dropped). Only titles and
 * short texts live here, and the text is cut and stripped of markup before it is stored.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { plainShort } from "@kesher/shared";
import { writeFileSafe } from "./replace-file.js";

/** Why the lead chat wrote to Claude. */
export type LeadForClaudeKind = "question" | "decision" | "task-too-big" | "failed-on-most-providers" | "failure-summary" | "waited-too-long" | "stuck-stop" | "partial-on-two" | "move-ask";

/** The kinds, for checking input. */
export const LEAD_FOR_CLAUDE_KINDS: readonly LeadForClaudeKind[] = ["question", "decision", "task-too-big", "failed-on-most-providers", "failure-summary", "waited-too-long", "stuck-stop", "partial-on-two", "move-ask"];

/** One item of the channel: either for Claude (`from: "lead"`) or Claude's answer (`from: "claude"`). */
export interface LeadMessage {
  id: string;
  at: number;
  from: "lead" | "claude";
  kind?: LeadForClaudeKind;
  text: string;
  /** For a lead message: Claude has read it. For a Claude reply: the id it answers. */
  read?: boolean;
  replyTo?: string;
}

/** The channel's store. */
export class LeadInbox {
  /** The most items kept. */
  static readonly MAX = 100;
  private items: LeadMessage[] = [];
  private saving?: Promise<void>;
  private readonly watchers = new Set<() => void>();

  /** Calls `fn` after every change (the lead chat's live feed). Returns the stop function. */
  watch(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => void this.watchers.delete(fn);
  }

  /**
   * @param file - The JSON file (absent: memory only, as in tests).
   * @param now - The clock (ms).
   */
  constructor(private readonly file?: string, private readonly now: () => number = Date.now) {}

  /** Reads the file once (a missing or broken file is an empty channel). */
  async load(): Promise<this> {
    if (!this.file) return this;
    const raw = JSON.parse(await readFile(this.file, "utf8").catch(() => "[]")) as unknown;
    if (Array.isArray(raw)) this.items = raw.filter((m): m is LeadMessage => !!m && typeof m.id === "string" && typeof m.text === "string").slice(-LeadInbox.MAX);
    return this;
  }

  private save(): void {
    if (!this.file) return;
    const file = this.file;
    this.saving = (this.saving ?? Promise.resolve()).then(() => writeFileSafe(file, JSON.stringify(this.items)).catch(() => undefined));
  }

  private push(m: LeadMessage): LeadMessage {
    this.items.push(m);
    if (this.items.length > LeadInbox.MAX) this.items.splice(0, this.items.length - LeadInbox.MAX);
    this.save();
    for (const w of this.watchers) w();
    return m;
  }

  /**
   * The lead chat puts a request for Claude ("נשלח לקלוד").
   *
   * @param kind - Why (an unknown kind becomes `question`).
   * @param text - What Claude should look at (cut to 600 characters, no markup).
   */
  send(kind: string, text: string): LeadMessage {
    const k = (LEAD_FOR_CLAUDE_KINDS as readonly string[]).includes(kind) ? (kind as LeadForClaudeKind) : "question";
    return this.push({ id: randomUUID().slice(0, 8), at: this.now(), from: "lead", kind: k, text: plainShort(text, 600), read: false });
  }

  /**
   * Claude reads what is pending, and it is marked read (a second call returns only what is new).
   *
   * @param keep - Leave them unread (a peek).
   */
  pending(keep = false): LeadMessage[] {
    const out = this.items.filter((m) => m.from === "lead" && !m.read);
    if (!keep && out.length) {
      for (const m of out) m.read = true;
      this.save();
    }
    return out.map((m) => ({ ...m }));
  }

  /**
   * Claude's answer or status, shown in the lead chat as a "Claude" card.
   *
   * @param text - The answer (cut to 800 characters, no markup).
   * @param replyTo - The id of the message it answers.
   */
  reply(text: string, replyTo?: string): LeadMessage {
    return this.push({ id: randomUUID().slice(0, 8), at: this.now(), from: "claude", text: plainShort(text, 800), ...(replyTo && /^[\w-]{1,16}$/.test(replyTo) ? { replyTo } : {}) });
  }

  /** Everything, oldest first, for the lead chat page. */
  list(): LeadMessage[] {
    return this.items.map((m) => ({ ...m }));
  }
}
