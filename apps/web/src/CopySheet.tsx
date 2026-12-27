import { useEffect, useRef, useState } from "react";
import { onCopySheet } from "./clipboard";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";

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
    <Dialog open bare title={L("העתקה ידנית", "Copy by hand")} onClose={close} backdropClassName="dialog-backdrop on-top" className="dialog card stack">
      <b>{L("ההעתקה האוטומטית לא עבדה כאן", "Automatic copy did not work here")}</b>
      <span className="muted small">{L("הטקסט מסומן: לחיצה ארוכה ואז העתק.", "The text is selected: long-press, then Copy.")}</span>
      <textarea ref={area} readOnly dir="auto" rows={6} value={text} onFocus={(e) => e.currentTarget.select()} style={{ width: "100%" }} />
      <div className="row"><Button variant="primary" type="button" onClick={close}>{L("סגירה", "Close")}</Button></div>
    </Dialog>
  );
}
