import { useEffect, useRef } from "react";

/**
 * Loads another batch when the Show more control comes into view. Activating the control moves
 * focus to the first new row so keyboard users can continue from where they left off.
 *
 * @param hidden - Number of rows still waiting to render.
 * @param more - Adds the next batch.
 * @param rowSelector - Selector for the rendered rows inside the control's parent.
 */
export function useScrollRows(hidden: number, more: () => void, rowSelector: string) {
  const marker = useRef<HTMLDivElement>(null);
  const nextRow = useRef<number | null>(null);

  useEffect(() => {
    const control = marker.current;
    if (nextRow.current !== null) {
      const row = control?.parentElement?.querySelectorAll(rowSelector)[nextRow.current];
      row?.querySelector<HTMLElement>("a[href], button")?.focus();
      nextRow.current = null;
    }
    if (!control || !hidden || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && !control.contains(document.activeElement)) {
        observer.disconnect();
        more();
      }
    });
    observer.observe(control);
    return () => observer.disconnect();
  }, [hidden, more, rowSelector]);

  return {
    marker,
    showMore: () => {
      nextRow.current = marker.current?.parentElement?.querySelectorAll(rowSelector).length ?? null;
      more();
    },
  };
}
