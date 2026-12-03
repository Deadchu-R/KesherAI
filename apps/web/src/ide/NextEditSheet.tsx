import * as React from "react";
import { getLocale, he$, type Locale } from "../i18n";

/** What a tap on the sheet does: take the edit, leave it, or ask why it is here. */
export type NextEditAction = "accept" | "skip" | "why";

/** What the sheet shows: open or closed, and whether the why line is under the title. */
export interface NextEditSheetState {
  /** Whether the sheet is over the code page. */
  open: boolean;
  /** Whether the why line is shown. */
  why: boolean;
}

/**
 * What each of the three buttons does to the sheet: Accept and Skip close it —
 * the caller inserts the edit or throws it away — and Why opens the why line
 * and closes it again.
 *
 * @param state - The sheet now.
 * @param action - The button that was tapped.
 * @returns The sheet after the tap.
 */
export function nextEditStep(state: NextEditSheetState, action: NextEditAction): NextEditSheetState {
  if (action === "why") return { open: state.open, why: !state.why };
  return { open: false, why: false };
}

/**
 * The edit's size for the title: `[+2]`, `[-1]` or `[+2/-1]`; nothing when the
 * size is not known.
 *
 * @param add - Lines the edit adds.
 * @param del - Lines the edit removes.
 * @returns The stat the way editors write it.
 */
export function editStat(add: number, del: number): string {
  if (add <= 0 && del <= 0) return "";
  if (del <= 0) return `[+${add}]`;
  if (add <= 0) return `[-${del}]`;
  return `[+${add}/-${del}]`;
}

/**
 * The phone's next-edit sheet: a 390 px card at the bottom of the code page
 * with the suggested edit and Accept, Skip and Why — a touchscreen has no Tab
 * or Esc, so the next edit is asked about in the open (research c-35 §4.3).
 *
 * The parent keeps the state and does what each button says; the sheet only
 * shows them. It has no hooks, so a test can call it and press its buttons.
 *
 * @param p - The file and line the edit is for, how big it is, why it was
 * suggested, and the handler of the three buttons.
 * @returns The sheet, or nothing while it is closed.
 */
export function NextEditSheet(p: {
  /** Whether the sheet is over the code page. */
  open: boolean;
  /** The file the edit is for. */
  path: string;
  /** The line the edit starts at (1-based). */
  line: number;
  /** Lines the edit adds. */
  add?: number;
  /** Lines the edit removes. */
  del?: number;
  /** Why the model suggests it; the sheet's own line when it is not given. */
  why?: string;
  /** Whether the why line under the title is shown. */
  whyOpen?: boolean;
  /** Which language to show; the interface's language by default. */
  locale?: Locale;
  /** A button was tapped: "accept", "skip" or "why". */
  onAction: (action: NextEditAction) => void;
}): React.ReactNode {
  const loc = p.locale ?? getLocale();
  const L = (he: string, en: string) => (loc === "he" ? he$(he) : en);
  if (!p.open) return null;
  const stat = editStat(p.add ?? 0, p.del ?? 0);
  const title = `${L("הצעה לעריכה ב-", "Suggested edit in ")}${p.path} (${L("שורה", "line")} ${p.line})${stat ? ` ${stat}` : ""}`;
  const why = p.why || L(
    "המודל מציע להמשיך את הקוד לפי מה שלפניו.",
    "The model suggests continuing the code from what precedes it.",
  );
  return (
    <div className="next-edit-sheet" role="group" aria-label={title}>
      <p className="next-edit-title">✨ {title}</p>
      {p.whyOpen ? <p className="next-edit-why" dir="auto">{why}</p> : null}
      <div className="next-edit-actions">
        <button type="button" data-action="accept" onClick={() => p.onAction("accept")}>✓ {L("אישור", "Accept")}</button>
        <button type="button" data-action="skip" onClick={() => p.onAction("skip")}>✕ {L("דלג", "Skip")}</button>
        <button type="button" data-action="why" onClick={() => p.onAction("why")}>? {L("למה", "Why")}</button>
      </div>
    </div>
  );
}