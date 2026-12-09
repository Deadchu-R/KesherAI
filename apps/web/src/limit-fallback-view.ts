/**
 * The words of the "switch when a limit is hit" row and card (no React, so they are tested on their own): what a
 * waiting provider's line says, and the order's names. The reset is shown in the user's own clock; the PC sends the
 * time as ms, never as a formatted text.
 */
import type { LimitKind, LimitStatusRow } from "@kesher/shared";

/** A text in both languages. */
export interface Words {
  he: string;
  en: string;
}

/** What each kind of limit is called. */
export const LIMIT_KIND: Record<LimitKind, Words> = {
  rate: { he: "הגבלת קצב", en: "rate limit" },
  quota: { he: "המכסה נגמרה", en: "quota used up" },
  session: { he: "מגבלת סשן", en: "session limit" },
};

/**
 * One waiting provider's detail line: the kind of limit and when it is tried again ("estimated" when the provider did not
 * say), so a limit is never retried early and the user sees why.
 *
 * @param r - The row from the PC.
 * @param clock - Formats a time (ms) as the user's own HH:MM.
 */
export function limitDetail(r: Pick<LimitStatusRow, "kind" | "until" | "estimated">, clock: (ms: number) => string): Words {
  const kind = LIMIT_KIND[r.kind];
  const at = clock(r.until);
  return {
    he: `${kind.he} · לא לפני ${at}${r.estimated ? " (הערכה)" : ""}`,
    en: `${kind.en} · not before ${at}${r.estimated ? " (estimated)" : ""}`,
  };
}

/** The line shown when no provider is waiting for a reset. */
export const NONE_WAITING: Words = { he: "אין ספק שמחכה לאיפוס.", en: "No provider is waiting for a reset." };

/** The line shown while the switch is off. */
export const SWITCH_OFF: Words = { he: "כבוי: משימה מחכה לאיפוס של הספק שלה.", en: "Off: a task waits for its own provider's reset." };

/** The promise under the switch: only the owner's own providers, never a second account. */
export const OWN_ONLY: Words = {
  he: "עוברים רק בין הספקים שהגדרת, כל אחד פעם אחת: אין החלפת חשבונות ואין עקיפת מגבלות. משימת אבטחה או מידע פרטי שומרת על ההגבלות שלה.",
  en: "Only between your own configured providers, each once: no account rotation and no getting around a limit. A security or private task keeps its restrictions.",
};
