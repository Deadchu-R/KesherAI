import { useEffect, useRef, useState } from "react";
import { onCopySheet } from "./clipboard";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Shown when no automatic copy method worked (common in remote): the text sits in a
 * box, pre-selected, so a long-press / Ctrl+C copies it by hand. Mounted once in the app.
 */
export function CopySheet() {
  const [text, setText] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    return onCopySheet(setText);
  }, []);
  useEffect(() => {
    if (text !== null) {
      area.current?.focus();
      area.current?.select();
    }
  }, [text]);
  if (text === null) return null;
  const close = () => setText(null);
  return (
    <div className="dialog-backdrop on-top" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog card stack" role="dialog" aria-modal="true" aria-label={L("העתקה ידנית", "Copy by hand")} onKeyDown={(e) => e.key === "Escape" && close()}>
        <b>{L("ההעתקה האוטומטית לא עבדה כאן", "Automatic copy did not work here")}</b>
        <span className="muted small">{L("הטקסט מסומן: לחיצה ארוכה ואז העתק.", "The text is selected: long-press, then Copy.")}</span>
        <textarea ref={area} readOnly dir="auto" rows={6} value={text} onFocus={(e) => e.currentTarget.select()} style={{ width: "100%" }} />
        <div className="row"><Button variant="primary" type="button" onClick={close}>{L("סגירה", "Close")}</Button></div>
      </div>
    </div>
  );
}
