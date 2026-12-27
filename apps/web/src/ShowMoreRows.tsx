import type { ReactNode } from "react";
import { getLocale, he$ } from "./i18n";
import { useRowWindow } from "./list-window";
import { Button } from "./ui/Button";

/**
 * A long list drawn a part at a time with its "show more" button (list-window.ts), for places where a hook cannot go
 * (a page with early returns) or to keep the list's own re-draws to itself.
 *
 * @param props.items - The whole list.
 * @param props.render - Draws one row (with its own `key`).
 * @param props.resetKey - Changes when the list is a different one (filter, search); starts again from the first rows.
 * @param props.keep - Rows always drawn, e.g. the open one.
 * @param props.step - Rows per step.
 * @param props.moreClassName - Extra class for the button.
 */
export function WindowedRows<T>({ items, render, resetKey, keep, step, moreClassName }: { items: readonly T[]; render: (item: T) => ReactNode; resetKey?: unknown; keep?: (item: T) => boolean; step?: number; moreClassName?: string }) {
  const win = useRowWindow(items, { resetKey, ...(keep ? { keep } : {}), ...(step ? { step } : {}) });
  return (
    <>
      {win.rows.map(render)}
      <ShowMoreRows hidden={win.hidden} onMore={win.more} {...(moreClassName ? { className: moreClassName } : {})} />
    </>
  );
}

/**
 * The "show more" button under a list drawn a part at a time (list-window.ts); nothing when every row is drawn.
 *
 * @param props.hidden - How many rows are not drawn.
 * @param props.onMore - Draws the next rows.
 * @param props.className - Extra class (e.g. to fit the side list).
 */
export function ShowMoreRows({ hidden, onMore, className }: { hidden: number; onMore: () => void; className?: string }) {
  if (hidden <= 0) return null;
  const text = getLocale() === "he" ? he$(`הצג עוד (${hidden} נוספים)`) : `Show more (${hidden} more)`;
  return (
    <Button variant="link" className={`show-more-rows${className ? ` ${className}` : ""}`} onClick={onMore}>
      {text}
    </Button>
  );
}
