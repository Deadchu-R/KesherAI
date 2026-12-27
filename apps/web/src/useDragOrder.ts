import { useEffect, useRef, useState } from "react";
import type * as React from "react";
import { reorderOver } from "./list-order";

/**
 * Long press, then drag, to reorder a list (links, blocks) (mouse or finger).
 * A short press still opens the link; moving before the press is long
 * enough scrolls as usual.
 *
 * @param order - The items, in order.
 * @param onOrder - Saves the new order.
 */
export function useDragOrder(order: string[], onOrder: (next: string[]) => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const press = useRef<{ id: string; x: number; y: number; timer: number } | null>(null);
  const moved = useRef(false);
  // While dragging with a finger, the page must not scroll (that would cancel the drag).
  useEffect(() => {
    if (!dragging) return;
    const stop = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", stop, { passive: false });
    return () => document.removeEventListener("touchmove", stop);
  }, [dragging]);
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  const props = (id: string) => ({
    "data-drag-id": id,
    // A link's own drag (to the address bar) would take over the mouse.
    draggable: false,
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      moved.current = false;
      const el = e.currentTarget;
      const pointer = e.pointerId;
      press.current = {
        id,
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          setDragging(id);
          moved.current = true;
          try {
            el.setPointerCapture(pointer);
          } catch {
            // the pointer is gone
          }
          navigator.vibrate?.(12);
        }, 450),
      };
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (!dragging) {
        if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 8) cancel();
        return;
      }
      e.preventDefault();
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-drag-id]")?.dataset.dragId;
      const next = over ? reorderOver(order, dragging, over) : null;
      if (next) onOrder(next);
    },
    onPointerUp: () => {
      cancel();
      setDragging(null);
    },
    onPointerCancel: () => {
      cancel();
      setDragging(null);
    },
    onClick: (e: React.MouseEvent) => {
      // The press that ended a drag does not open the page.
      if (moved.current) {
        e.preventDefault();
        moved.current = false;
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (press.current || dragging) e.preventDefault();
    },
  });
  return { dragging, props };
}
