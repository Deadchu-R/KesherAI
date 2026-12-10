/**
 * The "answer through the free cloud?" line of a chat (core reroute-offer.ts sends a `reroute_offer` event; the line
 * sits under the turn, RerouteLine.tsx). Pure helpers, so they are tested without a page.
 */
import type { AgentEvent, RerouteReason } from "@kesher/shared";

/**
 * The offer that is still open: the newest `reroute_offer` after the last user message, unless an answer (or a
 * note that the turn goes through the cloud) already came after it.
 *
 * @param events - The chat's events.
 * @returns Its reason, or undefined when there is no open offer.
 */
export function openRerouteOffer(events: readonly AgentEvent[]): RerouteReason | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "user" || e.type === "assistant") return undefined;
    if (e.type === "reroute_offer") return e.reason;
  }
  return undefined;
}

/**
 * What happened, in the user's language.
 *
 * @param reason - Why the offer was made.
 * @param he - Hebrew (else English).
 */
export function rerouteWhy(reason: RerouteReason, he: boolean): string {
  switch (reason) {
    case "oom":
      return he ? "המחשב הראשי נגמר לו הזיכרון" : "The main PC ran out of memory";
    case "off":
      return he ? "המודל המקומי כבוי" : "The local model is off";
    default:
      return he ? "המחשב הראשי עסוק, אין תשובה כבר כמה שניות" : "The main PC is busy: no answer for a few seconds";
  }
}
