import { useEffect, useRef, useState } from "react";
import { getLocale, he$ } from "../i18n";
import { SheetHandle } from "../SheetHandle";
import { editPreview, editStats, type NextEdit } from "./next-edit";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The "Why" text: what the edit does, from its own numbers (the model gives no reason). */
function whyText(e: NextEdit, added: number, removed: number): string {
  const range = e.endLine < e.startLine ? `${e.startLine}` : `${e.startLine}-${e.endLine}`;
  return L(
    `המודל מציע לשנות את שורות ${range} לפי מה שכתבת עכשיו: ${added} נוספות, ${removed} יוסרו. אפשר לבטל אחרי ההחלה.`,
    `The model suggests changing lines ${range} to follow what you just typed: ${added} added, ${removed} removed. You can undo after accepting.`,
  );
}

/**
 * The "next edit" card of the code editor. On a phone it is a bottom sheet in the thumb zone (no Tab or Esc key
 * there): "Suggested edit in FILE (line N) +2/-1" with a small preview and big Apply / Dismiss buttons. Tapping the
 * code outside it or swiping it down dismisses it; Esc does too. On a wide screen it is the same card, in the flow.
 * It acts by itself (no chat message): Apply changes the editor's text through `onApply`.
 *
 * @param props.path - The file's name as shown (the folder part is cut).
 * @param props.doc - The text the edit refers to (for the preview and counts).
 * @param props.edit - The suggested edit.
 * @param props.onApply - Apply the edit.
 * @param props.onDismiss - Close without applying.
 */
export default function NextEditSheet(p: { path: string; doc: string; edit: NextEdit; onApply: () => void; onDismiss: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [why, setWhy] = useState(false);
  const { added, removed } = editStats(p.doc, p.edit);
  const { old, next } = editPreview(p.doc, p.edit);
  const name = p.path.replace(/\\/g, "/").split("/").pop() || p.path;
  const dismiss = useRef(p.onDismiss);
  dismiss.current = p.onDismiss;

  // Esc, and a tap anywhere outside the card (the code), close it without touching the keyboard.
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && dismiss.current();
    const tap = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (box.current && el && !box.current.contains(el) && !el.closest(".code-toolbar, img, .shot-lightbox")) dismiss.current();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", tap);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", tap);
    };
  }, []);

  return (
    <div
      ref={box}
      className="next-edit-sheet"
      role="dialog"
      aria-label={L("עריכה מוצעת", "Suggested edit")}
    >
      <SheetHandle className="next-edit-grip" onDismiss={p.onDismiss} />
      <div className="next-edit-head">
        <span aria-hidden="true">✨</span>
        <span className="next-edit-title">
          {L("עריכה מוצעת ב-", "Suggested edit in ")}<bdi className="mono" dir="ltr">{name}</bdi> {L(`(שורה ${p.edit.startLine})`, `(line ${p.edit.startLine})`)}
        </span>
        <span className="next-edit-stats mono" dir="ltr">+{added}/-{removed}</span>
      </div>
      <pre className="next-edit-diff" dir="ltr">
        {old.map((l, i) => <span key={`o${i}`} className="next-edit-old">{`- ${l}\n`}</span>)}
        {next.map((l, i) => <span key={`n${i}`} className="next-edit-new">{`+ ${l}\n`}</span>)}
      </pre>
      {why && <p className="next-edit-why">{whyText(p.edit, added, removed)}</p>}
      <div className="next-edit-actions">
        <Button variant="primary" type="button" onClick={p.onApply}>✓ {L("החל", "Accept")}</Button>
        <Button type="button" onClick={p.onDismiss}>✕ {L("דלג", "Skip")}</Button>
        <Button type="button" aria-expanded={why} onClick={() => setWhy(!why)}>? {L("למה", "Why")}</Button>
      </div>
    </div>
  );
}
