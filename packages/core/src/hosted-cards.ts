/**
 * The cards and questions waiting in the chats kesherd runs (hosted-turns.ts): what the phone's, the watch's and the
 * inbox's lists and the notifications read of them. Filled from the same looks at a chat that watch its run; only the
 * open cards are kept, and nothing here answers one.
 */
import type { AgentEvent, AgentSessionInfo } from "@kesher/shared";
import type { LiveView } from "./hosted-chat.js";

/** A waiting card or question. */
export type CardEvent = Extract<AgentEvent, { type: "approval_request" | "question" }>;

/** An answer to one: a card's decision, or a question's text. */
export type CardAnswer = { decision: "allow" | "always" | "deny"; feedback?: string; match?: string; grant?: unknown; scope?: unknown; minutes?: unknown; command?: unknown } | { text: string };

/** Whether kesherd took an answer; else why not. */
export type CardDone = { ok: true } | { ok: false; why: string };

/** What the chats' manager reads and asks of the chats kesherd runs. */
export interface EngineCards {
  /** The chats with a run or an open card. */
  views(): Iterable<[string, LiveView]>;
  /** An open card or question; undefined when it is not one of kesherd's. */
  card(conversationId: string, cardId: string): CardEvent | undefined;
  /** Answers it. `local` says the answer is given at this computer. */
  decide(conversationId: string, cardId: string, answer: CardAnswer, local: boolean): Promise<CardDone>;
}

/** What one look at a chat gave. */
export interface CardLook {
  status: AgentSessionInfo["status"];
  /** The events after {@link HostedCards.after}. */
  events?: AgentEvent[];
  /** The ids of the cards and questions still open. */
  pendingApprovals?: string[];
  pendingQuestions?: string[];
}

interface Chat {
  seq: number;
  status: AgentSessionInfo["status"];
  since: number;
  modelId: string | undefined;
  open: Map<string, CardEvent>;
}

const idOf = (e: AgentEvent): string | undefined => (e.type === "approval_request" || e.type === "approval_result" ? e.requestId : e.type === "question" || e.type === "answer" ? e.questionId : undefined);

/** The waiting cards of the hosted chats. */
export class HostedCards {
  private readonly chats = new Map<string, Chat>();

  /**
   * @param tell - Told of each new card and question, and of each one closed (the notifications).
   * @param now - The clock (tests).
   */
  constructor(
    private readonly tell: (conversationId: string, e: AgentEvent) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** The number of the last event taken of a chat. */
  after(id: string): number {
    return this.chats.get(id)?.seq ?? 0;
  }

  /**
   * Takes one look at a chat. A card asked and closed between two looks is not told of.
   *
   * @param id - The chat.
   * @param modelId - Its model.
   * @param look - kesherd's view.
   */
  take(id: string, modelId: string | undefined, look: CardLook): void {
    const chat = this.chats.get(id) ?? { seq: 0, status: "idle" as const, since: this.now(), modelId, open: new Map<string, CardEvent>() };
    this.chats.set(id, chat);
    if (chat.status !== look.status) chat.since = this.now();
    chat.status = look.status;
    chat.modelId = modelId;
    const pending = new Set([...(look.pendingApprovals ?? []), ...(look.pendingQuestions ?? [])]);
    for (const e of look.events ?? []) {
      chat.seq = Math.max(chat.seq, e.seq);
      const card = idOf(e);
      if (!card) continue;
      if (e.type === "approval_request" || e.type === "question") {
        if (!pending.has(card) || chat.open.has(card)) continue;
        chat.open.set(card, e);
        this.tell(id, e);
      } else if (chat.open.delete(card)) this.tell(id, e);
    }
    for (const card of [...chat.open.keys()]) if (!pending.has(card)) this.close(id, chat, card);
  }

  /** The chat is no longer followed: its cards are closed. */
  drop(id: string): void {
    const chat = this.chats.get(id);
    if (!chat) return;
    for (const card of [...chat.open.keys()]) this.close(id, chat, card);
    chat.status = "idle";
  }

  /** The app has the chat again: its cards are closed, and a later look starts from the first event. */
  forget(id: string): void {
    this.drop(id);
    this.chats.delete(id);
  }

  /** {@link drop} for every chat. */
  clear(): void {
    for (const id of this.chats.keys()) this.drop(id);
  }

  private close(id: string, chat: Chat, card: string): void {
    const asked = chat.open.get(card);
    if (!asked) return;
    chat.open.delete(card);
    const at = new Date(this.now()).toISOString();
    this.tell(id, asked.type === "question" ? { type: "answer", questionId: card, text: "", seq: chat.seq, at } : { type: "approval_result", requestId: card, decision: "deny", seq: chat.seq, at });
  }

  /** An open card or question. */
  card(id: string, cardId: string): CardEvent | undefined {
    return this.chats.get(id)?.open.get(cardId);
  }

  /** The chats with a run or an open card, as the manager's lists read a live chat. */
  *views(): Iterable<[string, LiveView]> {
    for (const [id, chat] of this.chats) {
      if (!chat.open.size && chat.status !== "running" && chat.status !== "waiting") continue;
      const of = (type: CardEvent["type"]) => [...chat.open].filter(([, e]) => e.type === type).map(([card]) => card);
      yield [
        id,
        {
          events: [...chat.open.values()],
          busy: chat.status === "running" || chat.status === "waiting",
          info: () => ({ status: chat.status, statusSince: chat.since, modelId: chat.modelId ?? "", pendingApprovals: of("approval_request"), pendingQuestions: of("question") }),
        },
      ];
    }
  }
}
