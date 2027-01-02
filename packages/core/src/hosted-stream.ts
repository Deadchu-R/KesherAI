/**
 * The text of an answer as kesherd writes it (hosted-turns.ts): each look at a chat tells the whole text so far
 * (`writing`), and the page gets only what it has not had, as `assistant_delta` events.
 */
import type { AgentEvent } from "@kesher/shared";

/** What one look tells of the answer being written. */
export interface Writing {
  turn: number;
  text: string;
}

/** One page's stream: how much of which turn it has. */
export class StreamedText {
  private turn: number | undefined;
  private had = 0;

  /**
   * @param events - The events of this look, sent to the page before the returned one.
   * @param writing - What the look tells.
   * @returns The piece to send after them, if there is one.
   */
  next(events: readonly AgentEvent[], writing: Writing | undefined): AgentEvent | undefined {
    const done = events.filter((e) => e.type === "assistant").map((e) => e.turn);
    if (done.length) {
      this.turn = undefined;
      this.had = 0;
    }
    // The whole answer is among the events: its pieces are not sent after it.
    if (!writing || done.includes(writing.turn)) return undefined;
    if (writing.turn !== this.turn || writing.text.length < this.had) this.had = 0;
    this.turn = writing.turn;
    const text = writing.text.slice(this.had);
    this.had = writing.text.length;
    return text ? { type: "assistant_delta", turn: writing.turn, text, seq: 0, at: new Date().toISOString() } : undefined;
  }
}
