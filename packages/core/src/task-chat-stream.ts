/**
 * The task chat and the lead chat answered as a stream on KesherAI's own page (desktop window, browser, or the phone
 * app in remote): the small CPU model's reply shows in a "Writing…" bubble while it is written (cpu-stream.ts reads
 * llama-server's events), then the full answer replaces it. The hub page gets the same through the relay, paced much
 * slower (hub-task-chat.ts `partialPacer`); here the page talks to the PC directly, so the pace only keeps a long
 * answer from sending one event per token.
 */
import { TASK_CHAT_LIMITS, type TaskChatAnswer } from "@kesher/shared";

/** One event of the stream: the reply so far, the full answer (the last event), or an error (also the last). */
export type TaskChatStreamEvent = { partial: string } | { answer: TaskChatAnswer } | { error: string };

/** The shortest gap between two partial events (ms). About 8 a second: smooth to read, light for remote. */
export const LOCAL_PARTIAL_MS = 120;

/**
 * Paces the reply so far for one answer on the PC's own page: a text is sent when it grew and at least
 * {@link LOCAL_PARTIAL_MS} passed since the last one. What is skipped is not lost; the next one or the answer has it.
 *
 * @param now - The clock (ms); injectable for tests.
 * @returns A function taking the reply so far and returning the text to send (trimmed to the reply's limit), or
 *   undefined to skip it.
 */
export function localPartialPacer(now: () => number = Date.now): (text: string) => string | undefined {
  let last = -Infinity;
  let shown = 0;
  return (text) => {
    const t = text.slice(0, TASK_CHAT_LIMITS.replyChars);
    if (!t.trim() || t.length <= shown) return undefined;
    const at = now();
    if (at - last < LOCAL_PARTIAL_MS) return undefined;
    last = at;
    shown = t.length;
    return t;
  };
}

/** Options of {@link streamTaskChat}. */
export interface StreamTaskChatOptions {
  /**
   * Aborted when the page went away (the route's `sse.closed`). It is handed to `run`, which passes it down to the CPU
   * model so the model stops writing (cpu-stream.ts) instead of running on to its token cap; once aborted, no event is
   * sent.
   */
  signal?: AbortSignal;
  /** The clock (ms); injectable for tests. */
  now?: () => number;
}

/**
 * Runs one ask and writes it as stream events: the paced partial replies while the model writes, then the answer.
 * A failure becomes an `{ error }` event; nothing is sent after the last event (a late partial is dropped), nor after
 * the page closed.
 *
 * @param send - Writes one event (the route's Server-Sent Events writer).
 * @param run - Answers the ask, calling its first argument with the model's reply so far; its second argument is the
 *   page's signal, to pass on to the model.
 * @param o - The page's signal and the clock.
 */
export async function streamTaskChat(send: (e: TaskChatStreamEvent) => void, run: (onPartial: (text: string) => void, signal?: AbortSignal) => Promise<TaskChatAnswer>, o: StreamTaskChatOptions = {}): Promise<void> {
  const pace = localPartialPacer(o.now);
  const signal = o.signal;
  let done = false;
  const emit = (e: TaskChatStreamEvent): void => {
    if (!signal?.aborted) send(e);
  };
  if (signal?.aborted) return;
  try {
    const answer = await run((soFar) => {
      if (done) return;
      const text = pace(soFar);
      if (text) emit({ partial: text });
    }, signal);
    done = true;
    emit({ answer });
  } catch (e) {
    done = true;
    emit({ error: e instanceof Error && e.message ? e.message : "The chat did not answer." });
  }
}
