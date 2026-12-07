/**
 * JSON text for a big value without holding the server's thread for the whole of it.
 *
 * A long run's chat is several MB; one `JSON.stringify` of it blocked every request for the length of the call on each
 * save (WORK_LIST 06.12, server loop blockers suspect 2). {@link stringifyInSlices} builds the same text piece by piece
 * (the big arrays element by element, a few levels deep) and gives the event loop a turn whenever a slice has run for
 * {@link SLICE_MS}, so requests and timers go on between the pieces. The result is byte-for-byte what `JSON.stringify`
 * returns; small values take the one-call path.
 */

/** How long one slice may hold the thread before the loop gets a turn. */
export const SLICE_MS = 8;

/** Arrays shorter than this are written with one `JSON.stringify` call (cheap, no point in slicing). */
const SLICE_ARRAYS_FROM = 32;

/** How deep the walk goes (chat → messages → a message → its events); below this, one call per value. */
const MAX_DEPTH = 4;

/** Options for {@link stringifyInSlices}; for tests. */
export interface SliceOptions {
  /** Slice length in ms (default {@link SLICE_MS}). */
  sliceMs?: number;
  /** Gives the loop a turn (default `setImmediate`). */
  yieldNow?: () => Promise<void>;
  /** Clock in ms (default `performance.now`). */
  now?: () => number;
}

const defaultYield = () => new Promise<void>((r) => setImmediate(r));

/**
 * The JSON text of `value`, the same as `JSON.stringify(value)`, built in slices that let the event loop run between
 * them. Values with a `toJSON` (dates and the like) and anything below the walked depth go through `JSON.stringify`
 * as they are, so its rules (undefined/function keys left out, `null` for them in arrays) hold everywhere.
 *
 * @param value - What to write; must not contain cycles (`JSON.stringify` would throw on them too).
 * @param opts - Slice length, yield and clock; the defaults suit the server.
 * @returns The JSON text, or `undefined` where `JSON.stringify` returns it (undefined, a function, a symbol).
 */
export async function stringifyInSlices(value: unknown, opts: SliceOptions = {}): Promise<string | undefined> {
  const sliceMs = opts.sliceMs ?? SLICE_MS;
  const yieldNow = opts.yieldNow ?? defaultYield;
  const now = opts.now ?? (() => performance.now());
  let sliceStart = now();
  const breathe = async () => {
    if (now() - sliceStart < sliceMs) return;
    await yieldNow();
    sliceStart = now();
  };

  const write = async (v: unknown, depth: number): Promise<string | undefined> => {
    if (depth >= MAX_DEPTH || v === null || typeof v !== "object" || typeof (v as { toJSON?: unknown }).toJSON === "function") {
      return JSON.stringify(v);
    }
    // Only plain objects and arrays are walked; anything else (boxed values, class instances) keeps JSON's own rules.
    const proto = Object.getPrototypeOf(v);
    if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) return JSON.stringify(v);
    if (Array.isArray(v)) {
      if (v.length < SLICE_ARRAYS_FROM && depth > 0) return JSON.stringify(v);
      const parts: string[] = [];
      for (const item of v) {
        parts.push((await write(item, depth + 1)) ?? "null");
        await breathe();
      }
      return `[${parts.join(",")}]`;
    }
    const parts: string[] = [];
    for (const key of Object.keys(v)) {
      const text = await write((v as Record<string, unknown>)[key], depth + 1);
      if (text !== undefined) parts.push(`${JSON.stringify(key)}:${text}`);
      await breathe();
    }
    return `{${parts.join(",")}}`;
  };

  return write(value, 0);
}
