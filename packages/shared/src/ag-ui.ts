/**
 * AG-UI (the Agent-User Interaction protocol) over KesherAI's session events (task r-20261205-203).
 *
 * A session's {@link AgentEvent} list is turned, in order, into the protocol's standard events (RUN_STARTED,
 * TEXT_MESSAGE_START/CONTENT/END, TOOL_CALL_START/ARGS/END/RESULT, RUN_FINISHED, RUN_ERROR); everything KesherAI has
 * on top (approval cards, plans, receipts…) goes out as CUSTOM with the event's type as its name, so an AG-UI client
 * draws the conversation and a KesherAI client loses nothing.
 *
 * Reliable streaming: every frame of a saved event carries `id: <seq>`, so a client that reconnects with
 * `Last-Event-ID` (EventSource does this by itself) gets only what it missed. Live text deltas (seq 0) have no id:
 * the saved `assistant` event that ends them is replayed instead.
 */
import type { AgentEvent } from "./agent.js";

/** The AG-UI event types KesherAI sends. */
export type AgUiEventType =
  | "RUN_STARTED"
  | "RUN_FINISHED"
  | "RUN_ERROR"
  | "TEXT_MESSAGE_START"
  | "TEXT_MESSAGE_CONTENT"
  | "TEXT_MESSAGE_END"
  | "TOOL_CALL_START"
  | "TOOL_CALL_ARGS"
  | "TOOL_CALL_END"
  | "TOOL_CALL_RESULT"
  | "CUSTOM";

/** One AG-UI event (the protocol's camelCase fields; `timestamp` in ms). */
export type AgUiEvent = { timestamp?: number } & (
  | { type: "RUN_STARTED"; threadId: string; runId: string }
  | { type: "RUN_FINISHED"; threadId: string; runId: string }
  | { type: "RUN_ERROR"; message: string; code?: string }
  | { type: "TEXT_MESSAGE_START"; messageId: string; role: "user" | "assistant" }
  | { type: "TEXT_MESSAGE_CONTENT"; messageId: string; delta: string }
  | { type: "TEXT_MESSAGE_END"; messageId: string }
  | { type: "TOOL_CALL_START"; toolCallId: string; toolCallName: string; parentMessageId?: string }
  | { type: "TOOL_CALL_ARGS"; toolCallId: string; delta: string }
  | { type: "TOOL_CALL_END"; toolCallId: string }
  | { type: "TOOL_CALL_RESULT"; messageId: string; toolCallId: string; content: string; role: "tool" }
  | { type: "CUSTOM"; name: string; value: unknown }
);

/** Session events that only feed KesherAI's own screens and are not sent over AG-UI. */
const SKIPPED = new Set<string>(["translated_delta"]);

/**
 * Turns one session's events into AG-UI events. Keeps the little state the protocol needs: the open run and the
 * assistant message being streamed, so deltas, the final answer and Stop close what they opened, once.
 */
export class AgUiStreamer {
  private runId: string | undefined;
  /** The assistant message being streamed (its turn), when deltas came before the final answer. */
  private open: { id: string; turn: number } | undefined;

  /** @param threadId - The conversation's id (AG-UI's thread). */
  constructor(private readonly threadId: string) {}

  /**
   * The AG-UI events for one session event, in order (none for a skipped event).
   *
   * @param e - The session event (saved or live).
   * @returns The events to send.
   */
  map(e: AgentEvent): AgUiEvent[] {
    const out: AgUiEvent[] = [];
    const ts = Date.parse(e.at);
    const timestamp = Number.isFinite(ts) ? ts : undefined;
    const push = (ev: AgUiEvent) => out.push(timestamp === undefined ? ev : { ...ev, timestamp });
    if (SKIPPED.has(e.type)) return out;
    if (e.type === "status") {
      if (e.status === "running" || e.status === "waiting") this.startRun(e.seq, push);
      else {
        this.closeMessage(push);
        if (this.runId) {
          if (e.status === "error") push({ type: "RUN_ERROR", message: e.message ?? "The run failed." });
          else push({ type: "RUN_FINISHED", threadId: this.threadId, runId: this.runId });
          this.runId = undefined;
        }
      }
      return out;
    }
    this.startRun(e.seq, push);
    switch (e.type) {
      case "user": {
        this.closeMessage(push);
        const messageId = `u-${e.seq}`;
        push({ type: "TEXT_MESSAGE_START", messageId, role: "user" });
        if (e.text) push({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: e.text });
        push({ type: "TEXT_MESSAGE_END", messageId });
        break;
      }
      case "assistant_delta": {
        if (!e.text) break;
        if (this.open && this.open.turn !== e.turn) this.closeMessage(push);
        if (!this.open) {
          this.open = { id: `a-${this.threadId}-${e.turn}`, turn: e.turn };
          push({ type: "TEXT_MESSAGE_START", messageId: this.open.id, role: "assistant" });
        }
        push({ type: "TEXT_MESSAGE_CONTENT", messageId: this.open.id, delta: e.text });
        break;
      }
      case "assistant": {
        if (this.open && this.open.turn === e.turn) {
          this.closeMessage(push);
          break;
        }
        this.closeMessage(push);
        const messageId = `a-${this.threadId}-${e.turn}`;
        push({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
        if (e.text) push({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: e.text });
        push({ type: "TEXT_MESSAGE_END", messageId });
        break;
      }
      case "tool_call": {
        const parentMessageId = this.open?.id;
        this.closeMessage(push);
        push({ type: "TOOL_CALL_START", toolCallId: e.callId, toolCallName: e.name, ...(parentMessageId ? { parentMessageId } : {}) });
        push({ type: "TOOL_CALL_ARGS", toolCallId: e.callId, delta: JSON.stringify(e.input ?? {}) });
        push({ type: "TOOL_CALL_END", toolCallId: e.callId });
        break;
      }
      case "tool_result":
        push({ type: "TOOL_CALL_RESULT", messageId: `t-${e.seq}`, toolCallId: e.callId, content: e.output, role: "tool" });
        break;
      default: {
        const { type, seq: _seq, at: _at, ...value } = e as AgentEvent & Record<string, unknown>;
        void _seq;
        void _at;
        push({ type: "CUSTOM", name: type, value });
      }
    }
    return out;
  }

  private startRun(seq: number, push: (ev: AgUiEvent) => void): void {
    if (this.runId) return;
    this.runId = `${this.threadId}:${seq}`;
    push({ type: "RUN_STARTED", threadId: this.threadId, runId: this.runId });
  }

  private closeMessage(push: (ev: AgUiEvent) => void): void {
    if (!this.open) return;
    push({ type: "TEXT_MESSAGE_END", messageId: this.open.id });
    this.open = undefined;
  }
}

/**
 * One Server-Sent Events frame for an AG-UI event.
 *
 * @param ev - The event.
 * @param id - The session event's seq, for `Last-Event-ID` resume (left out for live deltas, seq 0).
 * @returns The frame text, ending with the blank line.
 */
export function agUiFrame(ev: AgUiEvent, id?: number): string {
  return `${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(ev)}\n\n`;
}

/**
 * Where a reconnecting client resumes: the `Last-Event-ID` header wins over `?after=`.
 *
 * @param lastEventId - The header's value, if any.
 * @param after - The query value, if any.
 * @returns The last seq the client has (0: send everything).
 */
export function agUiResumeAfter(lastEventId: string | string[] | undefined, after: string | undefined): number {
  const raw = Array.isArray(lastEventId) ? lastEventId[0] : lastEventId;
  for (const v of [raw, after]) {
    const n = Number(v);
    if (v !== undefined && v !== "" && Number.isInteger(n) && n >= 0) return n;
  }
  return 0;
}
