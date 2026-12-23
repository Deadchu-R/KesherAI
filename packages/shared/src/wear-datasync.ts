/**
 * The phone's side of the event-driven DataClient sync (phone -> watch): one DataItem that carries the tile and
 * complication data. The phone puts it only when the tile data really changed (a task enters or leaves
 * waiting_approval, a count moves), so the watch refreshes its Tile and complication within seconds and nothing polls.
 * Pure; the native `DataClient.putDataItem` call lives in the notify plugin. Counts only: no titles, no text.
 */
import { isWearTile, type WearTileComplication } from "./wear-tile.js";

/** The DataItem path the watch listens on (`onDataChanged`) to refresh its Tile and complications. */
export const WEAR_SYNC_PATH = "/kesher/sync/tile";

/** The DataItem body: the tile, plus a counter so the watch can tell a newer item from an old one. */
export interface WearSyncItem {
  v: 1;
  tile: WearTileComplication;
  /** Grows by one on every push; the watch ignores an item that is not newer than the one it holds. */
  seq: number;
}

/** The tile without its timestamp: two tiles that differ only in `at` are the same news. */
function key(t: WearTileComplication): string {
  return JSON.stringify([t.state, t.label, t.value?.n ?? null, t.value?.unit ?? null, t.deepLink]);
}

/**
 * Decides whether the watch needs a new DataItem.
 * @param prev the last pushed item (or undefined at the start).
 * @param tile the tile now.
 * @returns the item to put, or `null` when nothing changed (no push, no wake-up on the watch).
 */
export function wearSyncNext(prev: WearSyncItem | undefined, tile: WearTileComplication): WearSyncItem | null {
  if (!isWearTile(tile)) return null;
  if (prev && key(prev.tile) === key(tile)) return null;
  return { v: 1, tile, seq: (prev?.seq ?? 0) + 1 };
}

/**
 * Whether the watch should take an incoming item over the one it holds.
 * @param held the item the watch keeps (or undefined).
 * @param got the item that arrived (any value).
 */
export function wearSyncAccepts(held: WearSyncItem | undefined, got: unknown): got is WearSyncItem {
  if (!got || typeof got !== "object") return false;
  const g = got as Record<string, unknown>;
  if (g.v !== 1 || typeof g.seq !== "number" || !Number.isInteger(g.seq) || g.seq < 1) return false;
  if (!isWearTile(g.tile)) return false;
  return !held || g.seq > held.seq;
}
