import type { Rect } from "./vision-ground.js";

type Point = { x: number; y: number; box?: Rect; confidence?: number };
type Lookup = () => Promise<Point | undefined>;

/**
 * Resolve a target in screenshot pixels, stopping at the first usable point.
 * @param sources - Lazy lookups for one query. Optional bridges can be offline.
 * @param signal - Stops fallback when the turn ends.
 */
export async function groundTarget(sources: { engine?: Lookup; uia?: Lookup; vlm: Lookup }, signal?: AbortSignal) {
  for (const tier of ["engine", "uia", "vlm"] as const) {
    signal?.throwIfAborted();
    let hit;
    try {
      hit = await sources[tier]?.();
    } catch (err) {
      if (tier === "vlm") throw err;
      continue;
    }
    signal?.throwIfAborted();
    if (!hit || !Number.isFinite(hit.x) || !Number.isFinite(hit.y)) continue;
    const rect: Rect = hit.box ?? [hit.x, hit.y, 1, 1];
    // Unknown confidence stays unknown, especially for name matches.
    return { rect, tier, confidence: hit.confidence ?? null, x: hit.x, y: hit.y };
  }
  return undefined;
}
