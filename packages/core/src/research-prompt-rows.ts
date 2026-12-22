/**
 * Research prompts (the reader's KesherAI#n) that have no inbox task, as rows for the task list (`kesher_tasks`), so every
 * Gemini research shows in one place with its number, state and report. A prompt made for an inbox task is left out
 * (the inbox row is the same research).
 */
import type { ConnectorTaskRow } from "@kesher/shared";
import { inboxIdOf } from "./research-adopt.js";

/** A research prompt as the list sees it. */
export interface PromptInfo { id: number; ref?: string; deep: boolean; title?: string; status?: string; file?: string }

/** The list state of a prompt's status: not sent = waiting, sent or scheduled = running at Gemini. */
function stateOf(status: string | undefined): string {
  return status === "done" ? "done" : status === "sent" || status === "scheduled" ? "running" : "waiting";
}

/**
 * @param prompts - Every research prompt.
 * @param inboxIds - The ids of the inbox tasks in the list.
 * @returns A row per prompt whose inbox task is not in the list (a prompt linked to a listed task is the same research), lowest number first.
 */
export function promptOnlyRows(prompts: readonly PromptInfo[], inboxIds: ReadonlySet<string>): ConnectorTaskRow[] {
  return prompts
    .filter((p) => {
      const i = inboxIdOf(p.ref);
      return !(i && inboxIds.has(i));
    })
    .sort((a, b) => a.id - b.id)
    .map((p) => ({
      taskId: String(p.id),
      title: `KesherAI#${p.id}  ${(p.title ?? "").slice(0, 200)}`,
      state: stateOf(p.status),
      executor: "gemini",
      kind: p.deep ? ("deep-research" as const) : ("research" as const),
      promptId: p.id,
      ...(p.file ? { reportFile: p.file.split(/[\\/]/).pop()! } : {}),
    }));
}
