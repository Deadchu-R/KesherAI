/**
 * Time to open each chat surface (WORK_LIST "Tools inside the chat": measure on the PC, a weak laptop and the phone
 * over remote). For every panel that opens it keeps how long its code took to arrive (the lazy chunk; 0 once it was
 * loaded before) and how long from the tap to the panel being on screen. Only the last {@link KEEP} opens, in memory,
 * nothing is sent anywhere. Read them in the browser's console with `kesherSurfaceTimes()` (on Android through
 * chrome://inspect).
 */

/** One open of a surface's panel. */
export interface SurfaceTime {
  /** The surface id (`code`, `video`, `page`…). */
  id: string;
  /** Milliseconds the panel's code took to load (undefined: it was loaded before). */
  loadMs?: number;
  /** Milliseconds from the open to the panel on screen. */
  openMs: number;
  /** When (ms since 1970). */
  at: number;
}

/** How many opens are kept. */
export const KEEP = 30;

const times: SurfaceTime[] = [];
const opening = new Map<string, number>();
const loads = new Map<string, number>();
const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Notes that a surface's panel is being opened (the start of its open time).
 *
 * @param id - The surface id.
 */
export function noteOpen(id: string): void {
  opening.set(id, now());
}

/**
 * Wraps a panel's lazy loader so the time its code takes to arrive is noted (the first time only: React calls it once).
 *
 * @param id - The surface id.
 * @param loader - The surface's `panel` loader.
 * @returns The same loader, timed.
 */
export function timedLoader<T>(id: string, loader: () => Promise<T>): () => Promise<T> {
  return async () => {
    const t0 = now();
    const m = await loader();
    loads.set(id, Math.round(now() - t0));
    return m;
  };
}

/**
 * Notes that a surface's panel is on screen: keeps one entry when an open was noted for it.
 *
 * @param id - The surface id.
 * @returns The entry kept, or undefined (no open was noted).
 */
export function noteShown(id: string): SurfaceTime | undefined {
  const t0 = opening.get(id);
  if (t0 === undefined) return undefined;
  opening.delete(id);
  const loadMs = loads.get(id);
  loads.delete(id);
  const entry: SurfaceTime = { id, ...(loadMs !== undefined ? { loadMs } : {}), openMs: Math.round(now() - t0), at: Date.now() };
  times.push(entry);
  if (times.length > KEEP) times.splice(0, times.length - KEEP);
  return entry;
}

/** The opens kept, oldest first (a copy). */
export function surfaceTimes(): SurfaceTime[] {
  return times.map((t) => ({ ...t }));
}

if (typeof globalThis !== "undefined") (globalThis as { kesherSurfaceTimes?: () => SurfaceTime[] }).kesherSurfaceTimes = surfaceTimes;
