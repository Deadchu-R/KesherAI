/**
 * Friendly network errors (2026-12-06, never-crash): a read that timed out showed the browser's raw text
 * ("signal timed out", "Failed to fetch") on the page. The shared fetch wrapper (`api.ts`) retries a plain read once
 * and then throws one of these instead, in Hebrew or English, so the ~870 places that show `e.message` read well.
 */
import { getLocale, he$ } from "./i18n";

/** What went wrong with the request itself (not an error answer from the server). */
export type NetFailure = "timeout" | "offline" | "aborted";

/** Raw browser texts for a request that got no answer in time (Chromium, Firefox, Safari). */
const TIMEOUT_RE = /signal timed out|timed? ?out|aborted due to timeout|timeout/i;
/** Raw browser texts for a request that never reached the computer. */
const OFFLINE_RE = /failed to fetch|networkerror|network error|load failed|network request failed|err_connection|err_network|err_internet/i;

/**
 * Classifies an error thrown by `fetch` (or a raw message) as a timeout, the network being down, a deliberate stop,
 * or none of these.
 *
 * @param e - The thrown value (Error, DOMException or string).
 * @returns The kind of network failure, or undefined for any other error (a server answer, a bug).
 */
export function netFailure(e: unknown): NetFailure | undefined {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === "TimeoutError") return "timeout";
  if (name === "AbortError") {
    // Some browsers report an AbortSignal.timeout() as an AbortError whose reason/message says "timeout".
    const why = String((e as { message?: unknown }).message ?? "");
    return TIMEOUT_RE.test(why) ? "timeout" : "aborted";
  }
  const msg = typeof e === "string" ? e : String((e as { message?: unknown } | null)?.message ?? "");
  if (!msg) return undefined;
  if (/signal timed out|aborted due to timeout/i.test(msg)) return "timeout";
  if (OFFLINE_RE.test(msg)) return "offline";
  // A plain TypeError from fetch is the network (CORS, DNS, refused); other TypeErrors are bugs and stay as they are.
  if (name === "TypeError" && /fetch/i.test(msg)) return "offline";
  return undefined;
}

/**
 * The text to show for a network failure, in the interface's language.
 *
 * @param kind - From {@link netFailure}.
 * @param remote - Whether the page talks to the PC through the relay (the phone), which changes the advice.
 */
export function netFailureText(kind: NetFailure, remote = false): string {
  const he = getLocale() === "he";
  if (kind === "timeout") {
    return he
      ? he$("המחשב לא ענה בזמן (אולי הוא עסוק). ננסה שוב בעוד רגע.")
      : "The computer did not answer in time (it may be busy). Trying again in a moment.";
  }
  if (kind === "offline") {
    if (remote) {
      return he
        ? he$("אין קשר למחשב כרגע (אינטרנט או המחשב כבוי). ננסה שוב בעוד רגע.")
        : "No connection to the computer right now (internet, or the computer is off). Trying again in a moment.";
    }
    return he ? he$("אין קשר לשרת של KesherAI כרגע. ננסה שוב בעוד רגע.") : "No connection to KesherAI's server right now. Trying again in a moment.";
  }
  return he ? he$("הבקשה בוטלה.") : "The request was stopped.";
}

/**
 * Any thrown value as text a person can read: a network failure becomes {@link netFailureText}, anything else keeps
 * its own message.
 *
 * @param e - The thrown value.
 * @param remote - Whether the page runs on the phone through the relay.
 */
export function friendlyError(e: unknown, remote = false): string {
  const kind = netFailure(e);
  if (kind) return netFailureText(kind, remote);
  if (typeof e === "string") return e;
  const msg = (e as { message?: unknown } | null)?.message;
  return typeof msg === "string" && msg ? msg : String(e);
}

/**
 * Whether a failed request is worth one more try by itself: a timeout or the network, for a read only (a write that
 * timed out may have happened already, so it is never sent twice).
 *
 * @param kind - From {@link netFailure}.
 * @param method - The HTTP method.
 */
export function shouldRetry(kind: NetFailure | undefined, method: string): boolean {
  return (kind === "timeout" || kind === "offline") && method.toUpperCase() === "GET";
}
