/**
 * Reads a streamed chat completion of the CPU models' llama-server (OpenAI-style Server-Sent Events), so a caller can
 * show the answer while it is written (the hub's Task chat sends it to the phone, paced). The whole text, the tokens
 * written and the engine's writing speed come back at the end, the same as a plain completion.
 */
import { readSSE } from "@kesher/providers";

/** What a streamed completion gives back once it ends. */
export interface StreamedCompletion {
  /** The whole answer. */
  text: string;
  /** Tokens written (from the last event's `usage`; 0 when the server did not say). */
  tokens: number;
  /** The engine's own writing speed (llama-server `timings`), when it said. */
  perSecond?: number;
}

/**
 * Reads the events of a streamed `/chat/completions` answer.
 *
 * @param body - The response body.
 * @param onText - Called with the whole text so far each time it grows. An error it throws is ignored.
 * @param signal - Aborted when the asker went away (the page closed): reading stops at the next event and the body is
 *   cancelled, which closes the connection so llama-server stops writing (the fetch given the same signal does too).
 * @returns The whole answer, its token count and the writing speed.
 * @throws The signal's reason once it is aborted.
 */
export async function readChatStream(body: ReadableStream<Uint8Array>, onText: (soFar: string) => void, signal?: AbortSignal): Promise<StreamedCompletion> {
  signal?.throwIfAborted();
  let text = "";
  let tokens = 0;
  let perSecond: number | undefined;
  for await (const data of readSSE(body)) {
    // Leaving the loop returns the reader, which cancels the body (and so the engine's connection).
    signal?.throwIfAborted();
    if (data === "[DONE]") break;
    let j: { choices?: Array<{ delta?: { content?: string | null } }>; usage?: { completion_tokens?: number }; timings?: { predicted_per_second?: number } };
    try {
      j = JSON.parse(data) as typeof j;
    } catch {
      continue;
    }
    const piece = j.choices?.[0]?.delta?.content;
    if (typeof piece === "string" && piece) {
      text += piece;
      try {
        onText(text);
      } catch {
        // A listener's failure never stops the answer.
      }
    }
    if (typeof j.usage?.completion_tokens === "number") tokens = j.usage.completion_tokens;
    if (typeof j.timings?.predicted_per_second === "number") perSecond = j.timings.predicted_per_second;
  }
  return { text, tokens, ...(perSecond ? { perSecond } : {}) };
}
