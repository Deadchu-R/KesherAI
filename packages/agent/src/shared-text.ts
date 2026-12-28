/**
 * A chat read from disk has each answer, tool argument and tool output twice: once in its `events` (what the chat
 * shows) and once in its `messages` (what the model gets), because the two lists are parsed apart. This points both
 * at one string. Only a string that is equal is replaced, so nothing a reader can see changes. A chat that ran in this
 * process already shares them.
 */
import type { AgentEvent, AgentMessage } from "@kesher/shared";

/** Shorter texts are left alone: the lookup would cost more than the copy. */
const MIN = 64;

/** Replaces each long string value of `into` with the equal one of `from`. */
function shareValues(from: Record<string, unknown>, into: Record<string, unknown>): void {
  if (from === into) return;
  for (const key of Object.keys(into)) {
    const value = from[key];
    if (typeof value === "string" && value.length >= MIN && into[key] === value) into[key] = value;
  }
}

/**
 * Makes `messages` use the strings `events` already holds.
 *
 * @param events - The chat's events (read only).
 * @param messages - The chat's messages; their equal strings are replaced in place.
 */
export function shareText(events: readonly AgentEvent[], messages: readonly AgentMessage[]): void {
  const answers = new Map<string, string>();
  const outputs = new Map<string, string>();
  const inputs = new Map<string, Record<string, unknown>>();
  for (const e of events) {
    if (e.type === "assistant") answers.set(e.text, e.text);
    else if (e.type === "tool_result") outputs.set(e.callId, e.output);
    else if (e.type === "tool_call") inputs.set(e.callId, e.input);
  }
  for (const m of messages) {
    if (m.role === "tool") {
      const output = m.toolCallId ? outputs.get(m.toolCallId) : undefined;
      if (output !== undefined && m.content === output) m.content = output;
    } else if (m.role === "assistant") {
      m.content = answers.get(m.content) ?? m.content;
      for (const call of m.toolCalls ?? []) {
        const input = inputs.get(call.id);
        if (input) shareValues(input, call.arguments);
      }
    }
  }
}
