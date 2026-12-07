import { useEffect, useRef, useState } from "react";
import { getLocale, he$ } from "../i18n";
import { editPreview, editStats, isSwipeDown, type NextEdit } from "./next-edit";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The "next edit" card of the code editor. On a phone it is a bottom sheet in the thumb zone (no Tab or Esc key
 * there): "Suggested edit in FILE (line N) +2/-1" with a small preview, big Apply / Dismiss buttons and a Why button
 * that shows the model's one-sentence reason for the edit. Tapping the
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
  const start = useRef<{ x: number; y: number } | null>(null);
  const { added, removed } = editStats(p.doc, p.edit);
  const { old, next } = editPreview(p.doc, p.edit);
  // Why: open only while the person reads the model's reason (an action sheet row, not another card).
  const [why, setWhy] = useState(false);
  const name = p.path.replace(/\\/g, "/").split("/").pop() || p.path;
  const dismiss = useRef(p.onDismiss);
  dismiss.current = p.onDismiss;

  // Esc, and a tap anywhere outside the card (the code), close it without touching the keyboard.
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && dismiss.current();
    const tap = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (box.current && el && !box.current.contains(el) && !el.closest(".code-toolbar")) dismiss.current();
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
      onTouchStart={(e) => (start.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY })}
      onTouchEnd={(e) => {
        const s = start.current;
        const t = e.changedTouches[0];
        start.current = null;
        if (s && t && isSwipeDown(s.x, s.y, t.clientX, t.clientY)) p.onDismiss();
      }}
    >
      <span className="next-edit-grip" aria-hidden="true" />
      <div className="next-edit-head">
        <span aria-hidden="true">✨</span>
        <span className="next-edit-title">
          {L("עריכה מוצעת ב-", "Suggested edit in ")}<bdi className="mono" dir="ltr">{name}</bdi> {L(`(שורה ${p.edit.startLine})`, `(line ${p.edit.startLine})`)}
        </span>
        <span className="next-edit-stats mono" dir="ltr">+{added}/-{removed}</span>
      </div>
      {why && (
        <p className="next-edit-why">
          {p.edit.why ||
            L(
              `המודל המקומי סרק את השורות סביב השורה ${p.edit.startLine} והציע עריכה קטנה אחת; הוא לא פירט למה.`,
              `The local model scanned the lines around line ${p.edit.startLine} and suggested one small edit; it did not say why.`,
            )}
        </p>
      )}
      <pre className="next-edit-diff" dir="ltr">
        {old.map((l, i) => <span key={`o${i}`} className="next-edit-old">{`- ${l}\n`}</span>)}
        {next.map((l, i) => <span key={`n${i}`} className="next-edit-new">{`+ ${l}\n`}</span>)}
      </pre>
      <div className="next-edit-actions">
        <button type="button" className="primary" onClick={p.onApply}>✓ {L("החל", "Apply")}</button>
        <button type="button" onClick={p.onDismiss}>✕ {L("דחה", "Dismiss")}</button>
        <button type="button" aria-expanded={why} onClick={() => setWhy((v) => !v)}>{L("למה?", "Why?")}</button>
      </div>
    </div>
  );
}
