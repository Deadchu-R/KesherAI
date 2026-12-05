/**
 * The page logic of "Copy all for Gemini" (Tasks › Designs, the chat card, the phone; server: packages/core
 * design-batch.ts): which rows a quick button ticks, and the words of the copy buttons. Pure, so it is tested without
 * the page.
 */
import { selectDesignRows, type DesignBatchRow, type DesignBatchScope } from "@kesher/shared";

/** The quick buttons that tick many rows at once. */
export type QuickPick = { scope: Exclude<DesignBatchScope, "category"> } | { scope: "category"; category: string };

/**
 * The ids a quick button ticks (held rows are never ticked).
 *
 * @param rows - The list.
 * @param pick - The button.
 */
export function quickPickIds(rows: readonly DesignBatchRow[], pick: QuickPick): string[] {
  return selectDesignRows(rows, pick.scope === "category" ? { scope: "category", category: pick.category } : { scope: pick.scope }).map((r) => r.id);
}

/**
 * Ticked ids that still exist in the list, in the list's order (a design that was designed meanwhile drops out).
 *
 * @param rows - The list.
 * @param ticked - The ticked ids.
 */
export function liveTicked(rows: readonly DesignBatchRow[], ticked: readonly string[]): string[] {
  const t = new Set(ticked);
  return rows.filter((r) => t.has(r.id) && !r.held).map((r) => r.id);
}

/**
 * One copy's button text: "Copy all for Gemini" for a single copy, "Copy 1 of 3" for a split one.
 *
 * @param index - The copy's place (1-based).
 * @param total - How many copies.
 * @param count - The designs in this copy.
 * @param he - True for Hebrew.
 */
export function copyButtonLabel(index: number, total: number, count: number, he: boolean): string {
  if (total <= 1) return he ? `העתק הכול ל-Gemini (${count})` : `Copy all for Gemini (${count})`;
  return he ? `העתקה ${index} מתוך ${total} (${count})` : `Copy ${index} of ${total} (${count})`;
}
