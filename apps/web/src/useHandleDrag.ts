import { useEffect, useRef, useState } from "react";
import type * as React from "react";
import { reorderOver } from "./list-order";

/** How close to the edge of the scrolled area the pointer starts scrolling it, and how fast (px per frame). */
const EDGE = 72;
const SPEED = 14;

/** The element that scrolls `el` up and down (the page itself when nothing nearer does). */
function scroller(el: HTMLElement): Element {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

/** A copy of the row that follows the pointer up and down; the row itself stays in the list as the drop place. */
function liftCopy(row: HTMLElement) {
  const at = row.getBoundingClientRect();
  const copy = row.cloneNode(true) as HTMLElement;
  copy.removeAttribute("data-edit-id");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.classList.add("lifted");
  Object.assign(copy.style, { position: "fixed", top: `${at.top}px`, left: `${at.left}px`, width: `${at.width}px`, margin: "0", pointerEvents: "none" });
  row.parentElement?.append(copy);
  // A transformed parent moves the origin of "fixed": put the copy exactly over the row.
  const put = copy.getBoundingClientRect();
  copy.style.top = `${2 * at.top - put.top}px`;
  copy.style.left = `${2 * at.left - put.left}px`;
  return { move: (by: number) => { copy.style.translate = `0 ${by}px`; }, drop: () => copy.remove() };
}

/**
 * Dragging a row by its handle (mouse or finger, at once: no long press in edit mode). The list reorders while
 * the row moves over the others, like Linear's and Notion's lists. The list scrolls when the pointer nears its
 * edge, and Escape puts the old order back.
 *
 * @param ids - The rows, in order. Each row's element carries `data-edit-id`.
 * @param onOrder - Shows and saves the new order.
 * @param lift - Also show a copy of the row that moves with the pointer (`.lifted`).
 */
export function useHandleDrag(ids: string[], onOrder: (next: string[]) => void, lift = false) {
  const [dragging, setDragging] = useState<string | null>(null);
  const order = useRef(ids);
  order.current = ids;
  const save = useRef(onOrder);
  save.current = onOrder;
  const start = useRef<{ row: HTMLElement; pointer: number; y: number } | null>(null);
  // The window follows the pointer: the row's own element moves in the list while it is dragged, which would
  // drop a pointer capture on it.
  useEffect(() => {
    const from = start.current;
    if (!dragging || !from) return;
    const { row, pointer } = from;
    const before = order.current;
    const box = row.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const area = scroller(row);
    const copy = lift ? liftCopy(row) : null;
    let y = from.y;
    let frame = 0;
    const over = () => {
      const id = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-edit-id]")?.dataset.editId;
      const next = id ? reorderOver(order.current, dragging, id) : null;
      if (next) save.current(next);
    };
    const scroll = () => {
      const view = area === document.scrollingElement ? { top: 0, bottom: innerHeight } : area.getBoundingClientRect();
      // Only after the pointer moved: a press near the edge alone scrolls nothing.
      const by = Math.abs(y - from.y) < 8 ? 0 : y < view.top + EDGE ? -SPEED : y > view.bottom - EDGE ? SPEED : 0;
      if (by) {
        area.scrollTop += by;
        over();
      }
      frame = requestAnimationFrame(scroll);
    };
    frame = requestAnimationFrame(scroll);
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      y = e.clientY;
      copy?.move(y - from.y);
      over();
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId === pointer) setDragging(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      save.current(before);
      setDragging(null);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
    addEventListener("keydown", key);
    return () => {
      cancelAnimationFrame(frame);
      copy?.drop();
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      removeEventListener("keydown", key);
    };
  }, [dragging, lift]);
  const handle = (id: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      const row = e.currentTarget.closest<HTMLElement>("[data-edit-id]");
      if (e.button !== 0 || !row) return;
      e.preventDefault();
      start.current = { row, pointer: e.pointerId, y: e.clientY };
      setDragging(id);
    },
    // A finger held on the handle must not open the system's menu.
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });
  return { dragging, handle };
}
