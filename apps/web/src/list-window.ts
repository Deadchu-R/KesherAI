/**
 * Long lists drawn a part at a time (2026-12-06, never-crash): the task inbox, the side list of conversations and the
 * research lists drew every row on every poll, hundreds of rows each, also on a 390 px phone. A list now draws its
 * first rows and a "show more" button adds the next ones; the row that is open (the active chat) is always drawn.
 */
import { useEffect, useMemo, useState } from "react";

/** How many rows a long list draws at first, and how many more each "show more" adds. */
export const ROW_STEP = 60;

/** What {@link windowRows} returns: the rows to draw and how many are left out. */
export interface RowWindow<T> {
  /** The rows to draw, in the list's order. */
  rows: T[];
  /** How many rows are not drawn. */
  hidden: number;
}

/**
 * The first `limit` rows of a list, plus any later row that must be seen (`keep`, e.g. the open conversation), in the
 * list's own order.
 *
 * @param items - The whole list.
 * @param limit - How many rows to draw at most (before the kept ones).
 * @param keep - Rows drawn even past the limit.
 */
export function windowRows<T>(items: readonly T[], limit: number, keep?: (item: T) => boolean): RowWindow<T> {
  if (items.length <= limit) return { rows: items.slice(), hidden: 0 };
  const rows = items.slice(0, Math.max(0, limit));
  if (keep) for (let i = rows.length; i < items.length; i++) if (keep(items[i]!)) rows.push(items[i]!);
  return { rows, hidden: items.length - rows.length };
}

/**
 * A long list drawn {@link ROW_STEP} rows at a time; a change of `resetKey` (a filter, a search) starts again from the
 * first rows.
 *
 * @param items - The whole list.
 * @param opts.step - Rows per step (default {@link ROW_STEP}).
 * @param opts.keep - Rows always drawn (see {@link windowRows}).
 * @param opts.resetKey - Changes when the list is a different one (filter, search, tab).
 * @returns The rows to draw, how many are hidden, and `more()` which draws the next step.
 */
export function useRowWindow<T>(items: readonly T[], opts: { step?: number; keep?: (item: T) => boolean; resetKey?: unknown } = {}): RowWindow<T> & { more: () => void } {
  const step = opts.step ?? ROW_STEP;
  const [limit, setLimit] = useState(step);
  useEffect(() => {
    setLimit(step);
  }, [opts.resetKey, step]);
  const { keep } = opts;
  const win = useMemo(() => windowRows(items, limit, keep), [items, limit, keep]);
  return { ...win, more: () => setLimit((n) => n + step) };
}
