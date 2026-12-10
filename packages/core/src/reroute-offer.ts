/**
 * The one-tap reroute to the free cloud (docs/research SYNTHESIS CH-14). When the chat's local model gives no word for
 * a while (a busy PC), runs out of memory or is off, and a free cloud helper is ready, the chat gets one
 * `reroute_offer` event: a line with a button "Answer through the free cloud". Nothing leaves the PC until the user
 * taps (the keys stay the user's own; an incognito chat never gets the offer). The tap stops the turn and answers the
 * last message again through the pool, for that turn only (conversations.ts `rerouteFree`).
 *
 * This file holds the pure parts: the timer that notices "no first word" and the out-of-memory check.
 */
import type { AgentEvent, RerouteReason } from "@kesher/shared";

/** How long a local model may stay silent before the chat offers the free cloud (ms). */
export const REROUTE_SLOW_MS = 8000;

/**
 * Whether a model server's error means it ran out of memory (GPU or RAM) or context while loading or answering.
 *
 * @param message - The error text.
 */
export function isOutOfMemory(message: string): boolean {
  return /out of memory|\bOOM\b|cudaMalloc|failed to allocate|insufficient memory|not enough memory|alloc.*failed/i.test(message);
}

/** A running silence timer for one model call. */
export interface SlowWatch {
  /** The first word arrived: the offer is no longer needed. Safe to call again. */
  word(): void;
  /** The call ended (success, error or stop): drop the timer. Safe to call again. */
  stop(): void;
}

/**
 * Starts a timer for one model call: when no word has come after `afterMs`, `offer("slow")` is called once.
 *
 * @param offer - Called at most once, with "slow".
 * @param afterMs - The silence that counts as slow (default {@link REROUTE_SLOW_MS}).
 */
export function watchFirstWord(offer: (reason: RerouteReason) => void, afterMs: number = REROUTE_SLOW_MS): SlowWatch {
  const timer = setTimeout(() => offer("slow"), afterMs);
  // A pending offer must never keep the process alive.
  timer.unref?.();
  return {
    word: () => clearTimeout(timer),
    stop: () => clearTimeout(timer),
  };
}

/**
 * Whether the turn that runs (or just ended) has already shown the offer: one `reroute_offer` after the last user
 * message is enough, however many model calls the turn makes.
 *
 * @param events - The chat's events.
 */
export function offerShown(events: readonly AgentEvent[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "user" && !e.steered) return false;
    if (e.type === "reroute_offer") return true;
  }
  return false;
}

/** The chats whose current turn goes through the free cloud because the user tapped the offer (one turn only). */
export class RerouteMarks {
  private readonly marked = new Set<string>();

  /** Marks a chat. @param chatId - The chat. */
  mark(chatId: string): void {
    this.marked.add(chatId);
  }

  /** Whether the chat's model calls go through the free cloud now. @param chatId - The chat. */
  has(chatId: string): boolean {
    return this.marked.has(chatId);
  }

  /** The rerouted turn is over. @param chatId - The chat. */
  clear(chatId: string): void {
    this.marked.delete(chatId);
  }
}
