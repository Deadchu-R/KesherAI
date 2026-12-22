import { useState } from "react";
import {
  nextEditPhoneStrings,
  type NextEditPhoneAction,
  type NextEditPhoneStrings,
} from "./next-edit-phone";

export type { NextEditPhoneAction, NextEditPhoneStrings };

export interface NextEditSheetPhoneProps {
  /** Language for the visible strings. Defaults to Hebrew. */
  lang?: "he" | "en";
  /** Called when the user picks Accept, Skip or Why. */
  onAction?: (action: NextEditPhoneAction) => void;
  /** Whether the sheet is open. Defaults to true. */
  open?: boolean;
  /** Optional extra class name. */
  className?: string;
}

/**
 * 390 px bottom sheet for the next edit on the phone (CD-13, c-35 §4.3).
 * Renders nothing when closed. The Why action reveals the reason
 * text instead of closing the sheet.
 */
export function NextEditSheetPhone({
  lang = "he",
  onAction,
  open = true,
  className = "",
}: NextEditSheetPhoneProps) {
  const [showWhy, setShowWhy] = useState(false);
  if (!open) return null;

  const t = nextEditPhoneStrings(lang);
  const dir = lang === "he" ? "rtl" : "ltr";

  const handle = (action: NextEditPhoneAction) => {
    if (action === "why") {
      setShowWhy((v) => !v);
      onAction?.("why");
      return;
    }
    setShowWhy(false);
    onAction?.(action);
  };

  return (
    <div
      className={`next-edit-phone ${className}`.trim()}
      dir={dir}
      role="dialog"
      aria-modal="false"
      aria-label={t.title}
      data-lang={lang}
      data-testid="next-edit-phone"
    >
      <div className="next-edit-phone__grip" aria-hidden="true" />
      <div className="next-edit-phone__body">
        <h2 className="next-edit-phone__title">{t.title}</h2>
        {showWhy && <p className="next-edit-phone__why">{t.whyText}</p>}
        <div className="next-edit-phone__actions">
          <button
            type="button"
            className="next-edit-phone__btn next-edit-phone__btn--accept"
            onClick={() => handle("accept")}
          >
            {t.accept}
          </button>
          <button
            type="button"
            className="next-edit-phone__btn next-edit-phone__btn--skip"
            onClick={() => handle("skip")}
          >
            {t.skip}
          </button>
          <button
            type="button"
            className="next-edit-phone__btn next-edit-phone__btn--why"
            aria-expanded={showWhy}
            onClick={() => handle("why")}
          >
            {t.why}
          </button>
        </div>
      </div>
    </div>
  );
}

export default NextEditSheetPhone;
