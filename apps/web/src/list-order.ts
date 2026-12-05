/**
 * Reordering a list while one row is dragged over another (the sidebar's long-press drag and its edit mode).
 * Pure, so both drags share one rule and it can be tested without a browser.
 */

/**
 * The list after `dragging` is dragged over `over`: it takes the place of `over`, after it when it came from
 * above (moving down) and before it when it came from below (moving up), so the rows swap as the finger passes.
 *
 * @param order - The ids, in order.
 * @param dragging - The id being dragged.
 * @param over - The id under the pointer.
 * @returns The new order, or null when nothing changes (same row, or an id that is not in the list).
 */
export function reorderOver(order: readonly string[], dragging: string, over: string): string[] | null {
  if (dragging === over || !order.includes(dragging) || !order.includes(over)) return null;
  const next = order.filter((x) => x !== dragging);
  next.splice(next.indexOf(over) + (order.indexOf(over) > order.indexOf(dragging) ? 1 : 0), 0, dragging);
  return next;
}
