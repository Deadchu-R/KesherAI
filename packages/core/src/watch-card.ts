/**
 * The approval card for the Wear OS app (apps/android/wear): the phone message of an ask (phone-push.ts) mapped to what
 * the watch shows (docs/research/gemini/gemini-2026-11-30-approvals-from-a-wear-os-watch.md, Tier B). The phone app
 * passes the card over the Wearable Data Layer unchanged and sends the watch's answer to the same one-time button path
 * the notification's button uses (ActionReceiver), so a tap on the watch goes through the existing approve API.
 *
 * Rules: Deny comes first and is the default (the one in focus); an Approve (or Run, or any answer that is not a plain
 * Deny / cancel) needs a hold on the watch (`hold`; longer for a high-risk ask); a card carries no more than a short
 * title, the one-line question, the risk and the buttons (never the step's text or a file); it expires with its
 * buttons' codes, and an expired or unknown answer is never sent.
 */
import type { PhoneMessage } from "./phone-push.js";

/** One button on the watch. */
export interface WatchButton {
  /** What it does: `deny` (Deny, Not now, cancel) or `approve` (anything that says yes). */
  kind: "approve" | "deny";
  /** Its label (at most 20 characters). */
  label: string;
  /** The one-time answer path on the computer (the same as the notification button's). */
  path: string;
  /** The watch asks for a press-and-hold before sending it. */
  hold: boolean;
}

/** What the watch shows for one ask. */
export interface WatchCard {
  /** The card's version, so an older watch app can ignore a newer card. */
  v: 1;
  /** The ask (the chat or task it belongs to); the watch keeps one card per id. */
  id: string;
  title: string;
  /** The question line, when there is one. */
  q?: string;
  /** `high`: a destructive or sensitive step (longer hold, red). */
  risk: "high" | "normal";
  /** When the buttons stop working (ms since 1970), from the ask's own time limit. */
  expiresAt?: number;
  /** Deny first; the first button is the default focus. */
  buttons: WatchButton[];
}

/** The answer paths the phone accepts from a watch (the same set as the notification button's receiver). */
const ANSWER_PATH = /^\/?api\/(quick-approve\/[\w-]{32}\?d=(allow|deny)|quick-(run|cancel|answer|install)\/[\w-]{32})$/;

/**
 * Whether a path is one of the computer's one-time ask addresses (what the phone may post for a watch).
 *
 * @param path - The path the watch sent back.
 */
export function isWatchAnswerPath(path: string): boolean {
  return ANSWER_PATH.test(path);
}

/** Whether a button's path says no (a plain Deny or a cancel). */
function isDeny(path: string): boolean {
  return /\?d=deny$/.test(path) || /^\/?api\/quick-cancel\//.test(path);
}

/**
 * The card of a phone message, or nothing when it is not an ask with buttons.
 *
 * @param m - The phone message.
 * @param now - The time (ms), for `expiresAt`.
 * @returns The card; none for a message without buttons, or without a button that passes {@link isWatchAnswerPath}.
 */
export function watchCardOf(m: PhoneMessage, now = Date.now()): WatchCard | undefined {
  if (m.t !== "show" || m.ch !== "waiting" || !m.actions?.length) return undefined;
  const high = m.risk === "high";
  const buttons: WatchButton[] = m.actions
    .slice(0, 3)
    .filter((a) => isWatchAnswerPath(a.path))
    .map((a) => {
      const deny = isDeny(a.path);
      return { kind: deny ? ("deny" as const) : ("approve" as const), label: a.label.slice(0, 20), path: a.path, hold: !deny };
    })
    .sort((a, b) => Number(a.kind === "approve") - Number(b.kind === "approve"));
  if (!buttons.length) return undefined;
  const q = (m.q ?? "").slice(0, 120);
  return { v: 1, id: m.id, title: (m.title ?? "KesherAI").slice(0, 60), ...(q ? { q } : {}), risk: high ? "high" : "normal", ...(m.ttl ? { expiresAt: now + m.ttl } : {}), buttons };
}

/** How long a card the watch app acknowledged keeps it trusted to show the next ones (24 h). */
export const WATCH_ACK_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the phone's own (bridged) notification stays off the watch for one ask card. Every phone-worthy
 * notification bridges to the watch, except when the KesherAI watch app acknowledged a card within the last 24 h: then
 * the app's card replaces the bridged note for that card only. A watch app that is merely installed (never seen
 * showing a card) is not enough, since a card that was never shown would leave the watch with nothing.
 * The phone app (apps/android WearBridge.cardReplacesBridge) applies the same rule.
 *
 * @param hasCard - The notification carries a watch card (an ask with buttons).
 * @param lastAckAt - When the watch app last acknowledged a card (ms since 1970); 0 or less: never.
 * @param now - The time (ms).
 * @returns True to keep the bridged notification off the watch (`setLocalOnly`); false to let it bridge.
 */
export function cardReplacesBridge(hasCard: boolean, lastAckAt: number, now = Date.now()): boolean {
  return hasCard && lastAckAt > 0 && now - lastAckAt >= 0 && now - lastAckAt <= WATCH_ACK_TTL_MS;
}
