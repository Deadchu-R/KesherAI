/**
 * The approval card for the Wear OS app (apps/android/wear): the phone message of an ask (phone-push.ts) mapped to what
 * the watch shows (docs/research/gemini/gemini-2026-11-30-approvals-from-a-wear-os-watch.md, Tier B). The phone app
 * passes the card over the Wearable Data Layer unchanged and sends the watch's answer to the same one-time button path
 * the notification's button uses (ActionReceiver), so a tap on the watch goes through the existing approve API.
 *
 * Rules: Deny comes first and is the default (the one in focus); an Approve (or Run, or any answer that is not a plain
 * Deny / cancel) needs a hold on the watch (`hold`); a button the computer kept off watches (`watch: false`: the Approve
 * of a high-risk ask, which also needs the number match on another device) never reaches the card: the card says
 * `phoneOnly` and the watch offers Deny and "Open on phone" (`open`, the app page). A card carries no more than a short
 * title, the one-line question, the risk and the buttons (never the step's text or a file); it expires with its
 * buttons' codes, and an expired or unknown answer is never sent.
 *
 * The Data Layer messages between the phone and the watch: apps/android/wear/CONTRACT.md; the shared test fixture
 * (read by this file's test and the watch app's): apps/android/wear/src/test/resources/watch-contract.json.
 */
import type { PhoneMessage } from "./phone-push.js";
import { SUMMARY_MAX } from "@kesher/agent";

/** The Wearable Data Layer message paths (apps/android/wear/CONTRACT.md). The phone and watch apps use the same. */
export const WATCH_PATHS = {
  /** Phone -> watch: a card (JSON {@link WatchCard}). */
  card: "/kesher/approval",
  /** Phone -> watch: take a card away ({id}). */
  clear: "/kesher/approval/clear",
  /** Watch -> phone: an answer ({id, path}). */
  answer: "/kesher/answer",
  /** Watch -> phone: a card was shown ({id}). */
  seen: "/kesher/answer/seen",
  /** Phone -> watch: the status line for the Tile and complication ({@link WatchStatusMessage}, shared/watch-status.ts). */
  status: "/kesher/status",
  /** Phone -> watch: how an answer went ({id, status}: 2xx sent, 410 already answered, else failed). */
  answered: "/kesher/answered",
  /** Watch -> phone: whether the watch app may show notifications ({notif}); a blocked watch must not get its cards withheld from the bridge. */
  state: "/kesher/state",
} as const;

/** One button on the watch. */
export interface WatchButton {
  /**
   * What it does: `deny` (Deny, Not now, cancel), `approve` (anything that says yes) or `stop` (Stop task on a running
   * task's note). Anything but `deny` needs the hold and an unlocked watch on the watch.
   */
  kind: "approve" | "deny" | "stop";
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
  /** The question line, when there is one (at most 80 characters). */
  q?: string;
  /** `high`: a destructive or sensitive step (red; its Approve stays on the phone). */
  risk: "high" | "normal";
  /** Some answer (an Approve of a high-risk ask) is on the phone only: the watch shows "Open on phone". */
  phoneOnly?: true;
  /** The app page of the ask (`#/…`), for "Open on phone" (kesherai://open?path=…). */
  open?: string;
  /** When the buttons stop working (ms since 1970), from the ask's own time limit. */
  expiresAt?: number;
  /** Deny first; the first button is the default focus. */
  buttons: WatchButton[];
}

/** The answer paths the phone accepts from a watch (the same set as the notification button's receiver). */
const ANSWER_PATH = /^\/?api\/(quick-approve\/[\w-]{32}\?d=(allow|deny)|quick-(run|cancel|answer|install|stop)\/[\w-]{32})$/;

/**
 * Whether a path is one of the computer's one-time ask addresses (what the phone may post for a watch).
 *
 * @param path - The path the watch sent back.
 */
export function isWatchAnswerPath(path: string): boolean {
  return ANSWER_PATH.test(path);
}

/** Whether a button's path is a task's "Stop task" (ask-note.ts `quick-stop`). */
function isStop(path: string): boolean {
  return /^\/?api\/quick-stop\//.test(path);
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
  if (m.t !== "show" || !m.actions?.length) return undefined;
  // An ask waits on the "waiting" channel; a running task's note (any channel) may carry a Stop button.
  if (m.ch !== "waiting" && !m.actions.some((a) => isStop(a.path))) return undefined;
  const high = m.risk === "high";
  const all: WatchButton[] = m.actions
    .slice(0, 3)
    .filter((a) => a.watch !== false && isWatchAnswerPath(a.path))
    .map((a) => {
      const deny = isDeny(a.path);
      const kind = deny ? ("deny" as const) : isStop(a.path) ? ("stop" as const) : ("approve" as const);
      return { kind, label: a.label.slice(0, 20), path: a.path, hold: !deny };
    })
    .sort((a, b) => Number(a.kind !== "deny") - Number(b.kind !== "deny"));
  // A button kept off watches stays on the phone, and so does any yes of a high-risk ask (it also needs the number
  // match): the watch gets "Open on phone" for it.
  const buttons = high ? all.filter((b) => b.kind === "deny") : all;
  const phoneOnly = m.actions.slice(0, 3).some((a) => a.watch === false) || buttons.length < all.length;
  if (!buttons.length) return undefined;
  // At most 80 characters (desktop-risk.ts SUMMARY_MAX, the line an approval's summary fits), cut by code points.
  const qc = [...(m.q ?? "")];
  const q = qc.length > SUMMARY_MAX ? `${qc.slice(0, SUMMARY_MAX - 1).join("")}…` : qc.join("");
  const open = m.path && /^#\/[\w\-./?=&%:]{0,200}$/.test(m.path) ? m.path : undefined;
  return {
    v: 1,
    id: m.id,
    title: (m.title ?? "KesherAI").slice(0, 60),
    ...(q ? { q } : {}),
    risk: high ? "high" : "normal",
    ...(phoneOnly ? { phoneOnly: true as const } : {}),
    ...(open ? { open } : {}),
    ...(m.ttl ? { expiresAt: now + m.ttl } : {}),
    buttons,
  };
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
 * @param watchNotif - What the watch app last said about its notification permission (`/kesher/state`); false means the
 *   watch cannot show the card, so the bridged note is never held back. Unknown (undefined) counts as allowed.
 * @returns True to keep the bridged notification off the watch (`setLocalOnly`); false to let it bridge.
 */
export function cardReplacesBridge(hasCard: boolean, lastAckAt: number, now = Date.now(), watchNotif?: boolean): boolean {
  return hasCard && watchNotif !== false && lastAckAt > 0 && now - lastAckAt >= 0 && now - lastAckAt <= WATCH_ACK_TTL_MS;
}
