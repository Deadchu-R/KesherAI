/**
 * Helpers for "tap to select" and "tap to erase" on a picture (SYNTHESIS X-1): an embedding cache so the heavy
 * Segment Anything encoder runs once per picture and only the light decoder runs per tap, a crop-and-stitch plan so
 * inpaint / LaMa work on a small window around the mask, and a coalescer so a burst of pointer events makes one call.
 * Pure code, no model: the ONNX runners plug in later.
 */

/** A rectangle in picture pixels. */
export interface Box { x: number; y: number; w: number; h: number }

/**
 * Keeps the last few values by key (the SAM image embedding per picture hash), dropping the oldest used first.
 */
export class EmbeddingCache<V> {
  private readonly items = new Map<string, V>();
  /** @param max - how many pictures to keep (an embedding is a few MB). */
  constructor(private readonly max = 4) {}

  /** The cached value, marked as just used; undefined when not cached. */
  get(key: string): V | undefined {
    const v = this.items.get(key);
    if (v === undefined) return undefined;
    this.items.delete(key);
    this.items.set(key, v);
    return v;
  }

  /** Store a value; the least recently used one goes when over the limit. */
  set(key: string, value: V): void {
    this.items.delete(key);
    this.items.set(key, value);
    while (this.items.size > this.max) this.items.delete(this.items.keys().next().value as string);
  }

  /** The cached value, or the result of `make` (which is then cached); one call per key at a time. */
  async getOrMake(key: string, make: () => Promise<V>): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const v = await make();
    this.set(key, v);
    return v;
  }

  /** How many values are cached now. */
  get size(): number { return this.items.size; }
}

/**
 * The window to inpaint: the mask's box grown by `pad` (a share of its size, at least `minPad` px), kept inside the
 * picture, and snapped up to a multiple of `multiple` (LaMa wants 8) where the picture allows it.
 *
 * @param mask - the box of the painted mask.
 * @param pic - the picture size.
 * @returns the crop box; stitch the result back at the same place.
 */
export function cropPlan(mask: Box, pic: { w: number; h: number }, pad = 0.5, minPad = 32, multiple = 8): Box {
  const px = Math.max(minPad, Math.round(mask.w * pad));
  const py = Math.max(minPad, Math.round(mask.h * pad));
  let x0 = Math.max(0, mask.x - px);
  let y0 = Math.max(0, mask.y - py);
  let x1 = Math.min(pic.w, mask.x + mask.w + px);
  let y1 = Math.min(pic.h, mask.y + mask.h + py);
  const snap = (a: number, b: number, max: number): [number, number] => {
    const len = Math.ceil((b - a) / multiple) * multiple;
    if (len > max) return [a, b];
    const s = Math.min(a, max - len);
    return [Math.max(0, s), Math.max(0, s) + len];
  };
  [x0, x1] = snap(x0, x1, pic.w);
  [y0, y1] = snap(y0, y1, pic.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Runs `fn` with the newest arguments at most once at a time: events that come while it runs collapse into one
 * follow-up call (pointermove on a phone fires far faster than a decoder answers).
 *
 * @returns the function to call on each event.
 */
export function coalesce<A>(fn: (arg: A) => Promise<void>): (arg: A) => void {
  let running = false;
  let pending: { arg: A } | null = null;
  const run = async (arg: A): Promise<void> => {
    running = true;
    try { await fn(arg); } catch { /* the caller's fn reports its own errors */ }
    running = false;
    if (pending) { const next = pending.arg; pending = null; void run(next); }
  };
  return (arg) => { if (running) pending = { arg }; else void run(arg); };
}
