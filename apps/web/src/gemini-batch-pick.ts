/**
 * The page logic of "Copy many for Gemini" (Tasks › Designs, Research, Deep Research, Gemini code, the chat card, the
 * phone; server: packages/core gemini-batch.ts): which rows a quick button ticks, the one selection shared by every tab, and
 * the words of the copy buttons. Pure, so it is tested without the page.
 */
import { fitSlots, selectBatchRows, type BatchKind, type GeminiBatchRow, type BatchScope } from "@kesher/shared";

/** The quick buttons that tick many rows at once. */
export type QuickPick = { scope: Exclude<BatchScope, "category"> } | { scope: "category"; category: string };

/**
 * The keys a quick button ticks among the rows of the shown kinds (held rows are never ticked).
 *
 * @param rows - The list.
 * @param pick - The button.
 * @param kinds - The kinds shown (empty: every kind).
 */
export function quickPickKeys(rows: readonly GeminiBatchRow[], pick: QuickPick, kinds: readonly BatchKind[] = []): string[] {
  return selectBatchRows(rows, { ...(pick.scope === "category" ? { scope: "category" as const, category: pick.category } : { scope: pick.scope }), ...(kinds.length ? { kinds } : {}) }).map((r) => r.key);
}

/**
 * Ticked keys that still exist in the list, in the list's order (an item that was done meanwhile drops out).
 *
 * @param rows - The list.
 * @param ticked - The ticked keys.
 */
export function liveTicked(rows: readonly GeminiBatchRow[], ticked: readonly string[]): string[] {
  const t = new Set(ticked);
  return rows.filter((r) => t.has(r.key) && !r.held).map((r) => r.key);
}

/**
 * What a "Select all"-style button may tick: the wanted keys cut to the free slots at Gemini (items already in progress cost
 * none), and how many were left out so the page can say so.
 *
 * @param keys - The keys the button would tick.
 * @param rows - The list.
 * @param max - The owner's in-flight limit.
 */
export function ticksWithinLimit(keys: readonly string[], rows: readonly GeminiBatchRow[], max: number): { keys: string[]; over: number; free: number } {
  const r = fitSlots(keys, rows, max);
  return { keys: r.fit, over: r.over, free: r.free };
}

/**
 * The slots line: "3 of 10 slots used".
 *
 * @param used - Items in progress at Gemini.
 * @param max - The limit.
 * @param he - True for Hebrew.
 */
export function slotsLabel(used: number, max: number, he: boolean): string {
  return he ? `${used} מתוך ${max} מקומות תפוסים` : `${used} of ${max} slots used`;
}

/**
 * The rows the kind filter shows.
 *
 * @param rows - The list.
 * @param kinds - The kinds shown (empty: every kind).
 */
export function shownRows(rows: readonly GeminiBatchRow[], kinds: readonly BatchKind[]): GeminiBatchRow[] {
  return kinds.length ? rows.filter((r) => kinds.includes(r.kind)) : [...rows];
}

/**
 * One copy's button text: "Copy many for Gemini" for a single copy, "Copy 1 of 3" for a split one.
 *
 * @param index - The copy's place (1-based).
 * @param total - How many copies.
 * @param count - The items in this copy.
 * @param he - True for Hebrew.
 */
export function copyButtonLabel(index: number, total: number, count: number, he: boolean): string {
  if (total <= 1) return he ? `העתק הכול ל-Gemini (${count})` : `Copy many for Gemini (${count})`;
  return he ? `העתקה ${index} מתוך ${total} (${count})` : `Copy ${index} of ${total} (${count})`;
}

// ---- the one selection every tab shares (module state: moving between tabs keeps the ticks) ----

let ticked: string[] = [];
const listeners = new Set<() => void>();

/** @returns The ticked keys. */
export function getTicked(): readonly string[] {
  return ticked;
}

/**
 * Replaces the shared selection.
 *
 * @param next - The new ticked keys.
 */
export function setTicked(next: readonly string[]): void {
  ticked = [...new Set(next)];
  for (const l of listeners) l();
}

/**
 * Subscribes to the shared selection (for `useSyncExternalStore`).
 *
 * @param l - Called after every change.
 * @returns The unsubscribe function.
 */
export function subscribeTicked(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}
