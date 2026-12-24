import type { AgentMessage } from "@kesher/shared";

type Call = NonNullable<AgentMessage["toolCalls"]>[number];

const ABC = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Nine letters and digits: the strictest form a provider asks for (Mistral; providers' newToolCallId). */
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => ABC[b % ABC.length]).join("");

/**
 * Gives a new id to every tool call whose id the conversation already used. Some servers number the calls of each
 * answer from the start (GhostCLI: `call_0`, `call_1`, …). Reads are marked superseded, reopened by `tool_output` and
 * counted as still in view by their id, so a repeated id hid results the model still needed and it read the same
 * files until its request budget ran out (24.12).
 *
 * @param messages - The conversation before this answer.
 * @param calls - The answer's calls.
 * @returns The calls, each with an id of its own.
 */
export function uniqueCallIds(messages: readonly AgentMessage[], calls: readonly Call[]): Call[] {
  const used = new Set(messages.flatMap((m) => [...(m.toolCalls ?? []).map((c) => c.id), ...(m.toolCallId ? [m.toolCallId] : [])]));
  return calls.map((call) => {
    let id = call.id;
    while (used.has(id)) id = newId();
    used.add(id);
    return id === call.id ? call : { ...call, id };
  });
}
