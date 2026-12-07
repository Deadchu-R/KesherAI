/**
 * The automatic list of "Copy for Gemini" (Roee, 6.12: no ticking by hand): the next copy is filled from the waiting pool
 * in priority order, skipping what is in progress (claimed, or copied and still awaiting its claim) and what is private, up
 * to the owner's per-copy limit and the free slots. The owner can move an item up or down before he copies ({@link moveInOrder});
 * ticking by hand stays only as an override. Pure, shared by the card (apps/web) and "Copy next for Gemini", and kept out
 * of the surface files for their size budget.
 */
import { BATCH_KINDS, type BatchKind } from "./gemini-batch-request.js";
import type { GeminiBatchLimits, GeminiBatchRow } from "./gemini-batch.js";
import { categoryRank, isTaskCategory, TASK_CATEGORIES } from "./task-category.js";

/** The automatic pick: the keys in order, the free slots and the items in progress, and why nothing is taken (if so). */
export interface AutoBatchPick {
  keys: string[];
  /** "full": no free slot at Gemini; "none": nothing waiting. */
  blocked?: "full" | "none";
  free: number;
  used: number;
}

/**
 * The priority order of waiting rows: the owner's own order first (keys he moved), then by the category order of
 * docs/WORK_LIST.md (a row without one of those categories after all of them), then by kind (design, research, deep, code),
 * then by id (numbers ascending).
 *
 * @param rows - The rows to order (any state; the caller filters).
 * @param order - Keys in the owner's order (from {@link moveInOrder}); keys not in it follow.
 */
export function batchPriority(rows: readonly GeminiBatchRow[], order: readonly string[] = []): GeminiBatchRow[] {
  const pos = new Map(order.map((k, i) => [k, i] as const));
  const cat = (r: GeminiBatchRow) => (isTaskCategory(r.category) ? categoryRank(r.category) : TASK_CATEGORIES.length);
  const byId = (a: GeminiBatchRow, b: GeminiBatchRow) => (/^\d+$/.test(a.id) && /^\d+$/.test(b.id) ? Number(a.id) - Number(b.id) : a.id.localeCompare(b.id));
  return [...rows].sort((a, b) => (pos.get(a.key) ?? pos.size) - (pos.get(b.key) ?? pos.size) || cat(a) - cat(b) || BATCH_KINDS.indexOf(a.kind) - BATCH_KINDS.indexOf(b.kind) || byId(a, b));
}

/**
 * The next copy's items, chosen automatically: waiting rows only (an unclaimed copy past its claim window is waiting again),
 * never held ones, in {@link batchPriority} order, at most `perCopy` and never more than the free slots.
 *
 * @param rows - The list of GET /api/gemini-batch.
 * @param limits - The owner's limits (`maxInFlight`, `perCopy`).
 * @param o.kinds - Only these kinds (empty or absent: every kind).
 * @param o.order - The owner's own order (keys moved up or down).
 */
export function autoBatchKeys(rows: readonly GeminiBatchRow[], limits: Pick<GeminiBatchLimits, "maxInFlight" | "perCopy">, o: { kinds?: readonly BatchKind[]; order?: readonly string[] } = {}): AutoBatchPick {
  const used = rows.filter((r) => r.state === "sent").length;
  const free = Math.max(0, limits.maxInFlight - used);
  const waiting = batchPriority(rows.filter((r) => r.state === "waiting" && !r.held && (!o.kinds?.length || o.kinds.includes(r.kind))), o.order);
  if (!waiting.length) return { keys: [], blocked: "none", free, used };
  if (!free) return { keys: [], blocked: "full", free, used };
  return { keys: waiting.slice(0, Math.max(1, Math.min(limits.perCopy, free))).map((r) => r.key), free, used };
}

/**
 * Moves one key a place up or down in the shown order and returns the new owner's order (the whole shown list, so the move
 * sticks while the pool changes).
 *
 * @param shown - The keys as the card shows them now.
 * @param key - The key to move.
 * @param by - -1 up, +1 down.
 */
export function moveInOrder(shown: readonly string[], key: string, by: -1 | 1): string[] {
  const out = [...shown];
  const i = out.indexOf(key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}
