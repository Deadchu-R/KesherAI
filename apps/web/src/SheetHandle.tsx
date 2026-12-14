import { useRef } from "react";
import { isSwipeDown } from "./ide/next-edit";

/** Only a drag starting on the grip can dismiss. Omit onDismiss while the sheet is busy. */
export function SheetHandle({ onDismiss, className = "hsheet-handle" }: { onDismiss: (() => void) | undefined; className?: string }) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  return (
    <span
      className={className}
      aria-hidden="true"
      onPointerDown={(e) => {
        start.current = null;
        if (!onDismiss || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }}
      onPointerCancel={() => { start.current = null; }}
      onLostPointerCapture={() => { start.current = null; }}
      onPointerUp={(e) => {
        const s = start.current;
        start.current = null;
        if (s && s.id === e.pointerId && isSwipeDown(s.x, s.y, e.clientX, e.clientY)) onDismiss?.();
      }}
    />
  );
}
