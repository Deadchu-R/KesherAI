import type { AgentEvent } from "@kesher/shared";
import type { ModelTurn } from "@kesher/agent";
import { speakerLine } from "./shared-chat.js";

/** One turn of a side thread. */
export interface SideTurn {
  role: "user" | "assistant";
  text: string;
}

/** How much of the main chat goes with a side question (the newest part). */
const CONTEXT_CHARS = 12_000;

/** A side question as kesherd is asked it (kesherd-single.ts, `side`): what it builds the same prompt from. */
export interface SideQuestion {
  question: string;
  events: Array<{ type: "user" | "assistant"; text: string }>;
  thread: SideTurn[];
}

/** The newest messages of the chat, enough to fill the context kesherd cuts to the same length. */
function newest(main: readonly AgentEvent[]): SideQuestion["events"] {
  const out: SideQuestion["events"] = [];
  let size = 0;
  for (let i = main.length - 1; i >= 0 && size <= CONTEXT_CHARS; i--) {
    const e = main[i]!;
    if (e.type !== "user" && e.type !== "assistant") continue;
    out.unshift({ type: e.type, text: e.text });
    if (e.type === "user" || e.text.trim()) size += e.text.length;
  }
  return out;
}

/**
 * Side chats (audit F3, like Open WebUI's `/side` and Claude's `/btw`): a question beside a chat that never enters
 * its history. The main chat is read, never written: no event is added, no tool runs, nothing is remembered.
 * The threads live in memory only, one per chat, and are gone when KesherAI restarts.
 */
export class SideChats {
  private threads = new Map<string, SideTurn[]>();

  /**
   * @param convId - The chat.
   * @returns Its side thread so far.
   */
  thread(convId: string): SideTurn[] {
    return [...(this.threads.get(convId) ?? [])];
  }

  /**
   * Answers a side question with the main chat as read-only context.
   *
   * @param convId - The chat.
   * @param main - The chat's events (read only).
   * @param text - The side question.
   * @param turn - The chat's model.
   * @param signal - Stops the answer.
   * @param first - Asked before `turn` (kesherd's call of the same model); undefined: `turn` is asked.
   * @returns The answer.
   */
  async ask(convId: string, main: readonly AgentEvent[], text: string, turn: ModelTurn, signal: AbortSignal, first?: (q: SideQuestion) => Promise<string | undefined>): Promise<string> {
    const earlier = this.thread(convId);
    const answered = await first?.({ question: text, events: newest(main), thread: earlier });
    if (answered !== undefined) return this.keep(convId, earlier, text, answered);
    const lines: string[] = [];
    for (const e of main) {
      // A guest's message (shared-chat.ts) goes marked as untrusted, with its speaker.
      if (e.type === "user") lines.push(speakerLine(e.text));
      else if (e.type === "assistant" && e.text.trim()) lines.push(`Assistant: ${e.text}`);
    }
    let context = lines.join("\n\n");
    if (context.length > CONTEXT_CHARS) context = `…${context.slice(-CONTEXT_CHARS)}`;
    const system =
      "You answer a side question about the conversation below. It is a quick aside: answer it briefly and do not continue the conversation's task, do not use tools, and do not repeat the conversation. Reply in the user's language.\n\n--- The conversation (for context only) ---\n" +
      (context || "(empty)");
    const out = await turn({ messages: [{ role: "system", content: system }, ...earlier.map((t) => ({ role: t.role, content: t.text })), { role: "user", content: text }], tools: [] }, signal, () => undefined);
    return this.keep(convId, earlier, text, out.text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim());
  }

  private keep(convId: string, earlier: SideTurn[], text: string, answer: string): string {
    const next: SideTurn[] = [...earlier, { role: "user", text }, { role: "assistant", text: answer }];
    this.threads.set(convId, next.slice(-20));
    return answer;
  }

  /**
   * Forgets a chat's side thread.
   *
   * @param convId - The chat.
   */
  clear(convId: string): void {
    this.threads.delete(convId);
  }
}
