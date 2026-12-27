/**
 * Use for every modal: a sheet from the bottom on a phone (390 px), a centred dialog on a computer.
 * Keeps the focus inside, closes on Escape, and gives the focus back to what opened it (as Menu.tsx does).
 * Old: hand-made `role="dialog"` overlays -> Dialog.
 */
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import "./base.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  /** Closes on a tap on the backdrop (default true). */
  closeOnBackdrop?: boolean;
}

/** @returns A modal dialog when `open`, nothing otherwise. */
export function Dialog({ open, onClose, title, children, closeOnBackdrop = true }: DialogProps) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    (box.current?.querySelector<HTMLElement>(FOCUSABLE) ?? box.current)?.focus();
    return () => before?.focus?.();
  }, [open]);
  if (!open) return null;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
    if (e.key !== "Tab" || !box.current) return;
    const list = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0]!, last = list[list.length - 1]!;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="ui-dialog-backdrop" onMouseDown={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="ui-dialog" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined} tabIndex={-1} onKeyDown={onKey}>
        <h2 className="ui-dialog-title" dir="auto">{title}</h2>
        {children}
      </div>
    </div>
  );
}
