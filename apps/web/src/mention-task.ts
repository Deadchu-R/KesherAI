/** A sent message that names a task agent after `@` also queues a task for it, through the task inbox's own path. */
import { parseAgentMentions, type InboxMember } from "@kesher/shared";
import { api } from "./api";

/**
 * Queues the task, when the message names one of the inbox's agents. The same checks, limits and quota rules as any
 * other task; an agent out of quota gets it queued, it never moves to another one.
 *
 * @param text - The message that was sent.
 * @param skip - Names that mean something else in this chat (its own sub-agents).
 */
export async function queueMention(text: string, skip: readonly string[] = []): Promise<void> {
  const members = await api<InboxMember[]>("/api/inbox/members");
  const mention = parseAgentMentions(text, members.map((m) => ({ id: m.id, aliases: m.aliases.filter((a) => !skip.includes(a)) })));
  if (!mention?.task) return;
  await api("/api/task-inbox/tasks", { method: "POST", body: { title: mention.task.split("\n")[0]!.slice(0, 120), goal: mention.task, executor: mention.agent, risk: "low", check: "" } });
}
