/**
 * Keeps list rows stable across polls (the task inbox and the Designs tab re-drew every row on every answer because each
 * answer carried fresh row objects, even for rows that had not changed). A row that is equal to its old self keeps the
 * old object, so `React.memo` can skip it by identity.
 */

/** Whether two plain-data rows are equal (compared as JSON; rows are plain data from the API). */
function sameRow(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * The new rows, with the old object kept for every row (matched by `id`) that did not change.
 *
 * @param prev - The rows on screen (may be empty).
 * @param next - The rows of the new answer.
 * @returns `prev` itself when nothing changed (same rows, same order), else a new array that reuses the unchanged old rows.
 */
export function mergeById<T extends { id: string }>(prev: readonly T[] | undefined, next: readonly T[]): readonly T[] {
  if (!prev || prev.length === 0) return next;
  const old = new Map<string, T>();
  for (const r of prev) old.set(r.id, r);
  let same = prev.length === next.length;
  const rows = next.map((r, i) => {
    const o = old.get(r.id);
    const keep = o !== undefined && sameRow(o, r) ? o : r;
    if (keep !== prev[i]) same = false;
    return keep;
  });
  return same ? prev : rows;
}

/**
 * Whether two lists hold the same objects in the same order (a cheap prop comparison for `React.memo`).
 *
 * @param a - The first list.
 * @param b - The second list.
 */
export function sameItems(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((x, i) => x === b[i]);
}
