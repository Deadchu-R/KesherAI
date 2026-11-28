/**
 * The "the agent may be stuck" line of a user's chat (core chat-run-guard.ts sends a `run_guard` event; the line sits
 * under the live turn, RunGuardLine.tsx). Pure helpers, so they are tested without a page.
 */
import type { AgentEvent, RunGuardReason } from "@kesher/shared";

/**
 * The run guard's advice for the turn that runs now: the newest `run_guard` event after the last user message.
 *
 * @param events - The chat's events.
 * @returns Its reason, or undefined when this turn has none.
 */
export function currentGuardAdvice(events: readonly AgentEvent[]): RunGuardReason | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "user") return undefined;
    if (e.type === "run_guard") return e.reason;
  }
  return undefined;
}

/**
 * Why the line shows, in the user's language: what the guard saw.
 *
 * @param reason - The guard's reason.
 * @param he - Hebrew (else English).
 */
export function guardWhy(reason: RunGuardReason, he: boolean): string {
  switch (reason) {
    case "repeat":
      return he ? "הסוכן חוזר על אותו צעד" : "The agent repeats the same step";
    case "budget":
      return he ? "הסוכן עשה הרבה מאוד צעדים" : "The agent took very many steps";
    case "ceiling":
      return he ? "הסבב רץ כבר הרבה זמן" : "This turn has run for a long time";
    case "off-task":
      return he ? "הסוכן אולי סטה מהבקשה" : "The agent may have drifted from the request";
    default:
      return he ? "הסוכן לא מתקדם" : "The agent makes no progress";
  }
}

/**
 * The suggested hint the "Hint" button puts into the composer (the user sends or edits it; it is never sent by itself).
 *
 * @param reason - The guard's reason.
 * @param he - Hebrew (else English).
 */
export function guardHint(reason: RunGuardReason, he: boolean): string {
  switch (reason) {
    case "repeat":
      return he ? "אתה חוזר על אותו צעד. עצור, כתוב בשורה אחת מה ניסית ומה יצא, ונסה דרך אחרת." : "You keep repeating the same step. Stop, say in one line what you tried and what came out, and try another way.";
    case "budget":
    case "ceiling":
      return he ? "זה לוקח הרבה זמן. כתוב בקצרה מה כבר עשית, מה נשאר, ועשה רק את הצעד הקטן הבא." : "This is taking long. Briefly say what you did, what is left, and do only the next small step.";
    case "off-task":
      return he ? "חזור לבקשה המקורית שלי, ועשה רק מה שהיא מבקשת." : "Go back to my original request and do only what it asks.";
    default:
      return he ? "נראה שנתקעת. כתוב מה חוסם אותך, ונסה צעד אחר וקטן יותר." : "You seem stuck. Say what blocks you, and try a different, smaller step.";
  }
}
