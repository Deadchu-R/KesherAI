/**
 * Small readers for the lists inside an `/api/*` answer (2026-12-07 crash audit). A section that keeps an answer and
 * later maps over one of its lists crashed the whole page when the list was missing or `null`: the phone may talk to an
 * older PC, and a busy server may answer part of an object. These make the lists real arrays once, where the answer
 * arrives, so the rows never meet `undefined.map` or a `null` row.
 */

/**
 * A list as a real array, without `null` or missing rows.
 *
 * @param x - The field as it came.
 * @returns The rows (empty when it was not a list).
 */
export function listOf<T>(x: unknown): T[] {
  return Array.isArray(x) ? (x.filter((v) => v !== null && v !== undefined) as T[]) : [];
}

/**
 * An answer object with its list fields made real arrays ({@link listOf}).
 *
 * @param x - The answer as it came.
 * @param lists - The fields that are always lists (missing becomes empty).
 * @param optional - The fields that are lists when present (missing stays missing; an older PC has none).
 * @returns The answer, or undefined when it was not an object.
 */
export function withLists<T extends object>(x: unknown, lists: ReadonlyArray<keyof T & string>, optional: ReadonlyArray<keyof T & string> = []): T | undefined {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return undefined;
  const o: Record<string, unknown> = { ...(x as Record<string, unknown>) };
  for (const k of lists) o[k] = listOf(o[k]);
  for (const k of optional) if (o[k] === null || (o[k] !== undefined && !Array.isArray(o[k]))) delete o[k];
  else if (Array.isArray(o[k])) o[k] = listOf(o[k]);
  return o as T;
}
