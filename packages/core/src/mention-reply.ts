import type { Conversation, InboxTaskView } from "@kesher/shared";

/** The statuses where the named agent's report is final for now: it waits for review, or it ended. */
const REPORT_STATUSES: ReadonlySet<string> = new Set(["partial", "done", "failed", "declined", "skipped"]);

/** The most characters of a report kept in the chat. */
const REPLY_MAX = 6000;

/** The line that marks a reply as the one for a task; the chat itself remembers it, so a restart cannot post it twice. */
export const mentionReplyMark = (taskId: string): string => `[task ${taskId}]`;

/** The part of the conversation store the reply needs. */
export interface MentionReplyChats {
  getConversation(id: string): Promise<Conversation | undefined>;
  saveConversation(c: Conversation): Promise<unknown>;
}

/** Chats being written now: two asks for the same chat wait for each other, so the check and the save are one step. */
const writing = new Map<string, Promise<unknown>>();

/**
 * Adds the named agent's final report to the chat that named it, as one assistant message, exactly once. The report is
 * only text: nothing in it is run or approved.
 *
 * @param chats - The conversation store.
 * @param chatId - The chat that held the message with the `@name`.
 * @param task - The task as the inbox holds it.
 * @returns `posted`, `already` (it is in the chat), `waiting` (the task has no report yet) or `no-chat`.
 */
export function postMentionReply(chats: MentionReplyChats, chatId: string, task: Pick<InboxTaskView, "id" | "status" | "summary">): Promise<"posted" | "already" | "waiting" | "no-chat"> {
  if (!REPORT_STATUSES.has(task.status)) return Promise.resolve("waiting");
  const run = async (): Promise<"posted" | "already" | "no-chat"> => {
    const c = await chats.getConversation(chatId);
    if (!c) return "no-chat";
    const mark = mentionReplyMark(task.id);
    if (c.events.some((e) => e.type === "assistant" && e.text.startsWith(mark))) return "already";
    const report = (task.summary ?? "").trim().slice(0, REPLY_MAX) || `(${task.status})`;
    const last = c.events[c.events.length - 1];
    const turn = c.events.reduce((n, e) => ("turn" in e && typeof e.turn === "number" && e.turn > n ? e.turn : n), 0);
    const event = { seq: (last?.seq ?? 0) + 1, at: new Date().toISOString(), type: "assistant", turn, text: `${mark}\n${report}` };
    await chats.saveConversation({ ...c, events: [...c.events, event] } as Conversation);
    return "posted";
  };
  const next = (writing.get(chatId) ?? Promise.resolve()).then(run, run);
  const settled = next.catch(() => undefined);
  writing.set(chatId, settled);
  void settled.then(() => {
    if (writing.get(chatId) === settled) writing.delete(chatId);
  });
  return next;
}
