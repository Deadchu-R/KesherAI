import { useState } from "react";
import { getLocale, he$ } from "../i18n";

/** The phone action sheet's width: a phone screen, never wider. */
export const NEXT_EDIT_SHEET_WIDTH = 390;

/** The three actions of the sheet, in order. */
export const NEXT_EDIT_ACTIONS = ["accept", "skip", "why"] as const;
export type NextEditAction = (typeof NEXT_EDIT_ACTIONS)[number];

/**
 * The sheet's visible texts, Hebrew first (the app's `L(he, en)` pattern).
 * Pure, so the structure can be tested without the page.
 *
 * @param locale - "he" or "en" (anything else falls back to English).
 */
export function nextEditLabels(locale: string): Record<NextEditAction, string> {
  if (locale === "he") {
    return {
      accept: he$("קבל"),
      skip: he$("דלג"),
      why: he$("למה"),
    };
  }
  return { accept: "Accept", skip: "Skip", why: "Why" };
}

/**
 * The "next edit" action sheet for the phone: a 390px card pinned to the
 * bottom of the code page, with Accept / Skip / Why buttons. Tapping Why
 * shows the reason text; Accept and Skip call back to the caller.
 *
 * @param props.onAccept - Called when Accept is tapped.
 * @param props.onSkip - Called when Skip is tapped.
 * @param props.why - The reason text shown when Why is tapped (optional).
 */
export default function NextEdit({
  onAccept,
  onSkip,
  why,
}: {
  onAccept: () => void;
  onSkip: () => void;
  why?: string;
}) {
  const [showWhy, setShowWhy] = useState(false);
  const labels = nextEditLabels(getLocale());
  return (
    <div
      className="next-edit"
      role="dialog"
      aria-label={labels.accept}
      style={{ maxWidth: NEXT_EDIT_SHEET_WIDTH, width: "100%" }}
    >
      <div className="next-edit-actions">
        <button type="button" data-action="accept" onClick={onAccept}>
          {labels.accept}
        </button>
        <button type="button" data-action="skip" onClick={onSkip}>
          {labels.skip}
        </button>
        <button
          type="button"
          data-action="why"
          aria-expanded={showWhy}
          onClick={() => setShowWhy((v) => !v)}
        >
          {labels.why}
        </button>
      </div>
      {showWhy && why && <p className="next-edit-why">{why}</p>}
    </div>
  );
}
