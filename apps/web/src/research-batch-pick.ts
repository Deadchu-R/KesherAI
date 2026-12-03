/**
 * Which prompts a research card's own "Copy as batch" button sends (Tasks › Research; the server builds the batch,
 * research-batch.ts in packages/core). Pure, so it is tested without the page.
 */

/** The most prompts in one batch (the server's MAX_BATCH). */
export const MAX_BATCH = 6;

/** The fields of a research prompt that decide whether and how it goes in a batch. */
export interface BatchPickItem {
  id: number;
  kind: "research" | "plan";
  status: string;
  deep?: boolean;
}

/**
 * Whether a prompt can go in a batch: a regular research (not a plan, not Deep Research) that is not done yet.
 *
 * @param p - The prompt.
 */
export function batchable(p: BatchPickItem): boolean {
  return p.kind === "research" && !p.deep && p.status !== "done";
}

/**
 * The ids a card's "Copy as batch" sends: this prompt with the ticked ones when any other is ticked; else this prompt
 * with the batchable prompts after it in the list, then the ones before it (so a batch is one tap away, without
 * scrolling up to the batch bar). At most {@link MAX_BATCH}; fewer than two means there is nothing to batch with.
 *
 * @param p - The card's prompt.
 * @param list - The prompts shown, in order.
 * @param picked - The ticked ids.
 */
export function cardBatchIds(p: BatchPickItem, list: readonly BatchPickItem[], picked: readonly number[]): number[] {
  if (picked.some((i) => i !== p.id)) return [p.id, ...picked.filter((i) => i !== p.id)].slice(0, MAX_BATCH);
  const at = list.findIndex((x) => x.id === p.id);
  const others = [...list.slice(at + 1), ...list.slice(0, Math.max(0, at))].filter(batchable).map((x) => x.id);
  return [p.id, ...others].slice(0, MAX_BATCH);
}
