import { readJsonOr, writeJsonAtomic, isRecord } from "../safe-json.js";
import { kesherdSaved } from "../kesherd-stores.js";
import type { HttpFetch } from "./types.js";

/**
 * Coordinates of stays for the map, from OpenStreetMap's Nominatim. Its use policy (as searched 23.12; the page itself
 * was not read, so treat it as unverified): at most one request a second for the whole app, an identifying User-Agent,
 * cache the answers, no autocomplete. So: only when the map is opened, the first {@link GEOCODE_MAX} names, one request
 * at a time with a second between them, every answer (also "not found") kept on disk. Only the place's name and city
 * leave the computer.
 */

export const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
/** Identifies the app, never the user. */
export const GEOCODE_AGENT = "KesherAI/1.0 (travel map)";
/** Most names one call looks up. */
export const GEOCODE_MAX = 20;
/** The least time between two requests, ms. */
export const GEOCODE_GAP_MS = 1100;
/** Most answers kept (the oldest go first). */
export const GEOCODE_CACHE_MAX = 2000;

/** A point on the map. */
export interface GeoPoint {
  lat: number;
  lon: number;
}

/** What a look-up gives: the points found by name, and how many of the asked names have none. */
export interface GeocodeResult {
  points: Record<string, GeoPoint>;
  missing: number;
}

/** Looks places up, paced and cached. */
export class Geocoder {
  private cache: Record<string, GeoPoint | null> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private last = 0;

  /**
   * @param file - The cache file (none: memory only).
   * @param http - `fetch` (a fake in tests).
   * @param clock - The time and the wait (tests).
   */
  constructor(
    private readonly file: string | undefined,
    private readonly http: HttpFetch,
    private readonly clock: { now: () => number; sleep: (ms: number) => Promise<void> } = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
  ) {}

  /**
   * The coordinates of places in one city. Calls run one after another, so the pace holds for the whole app.
   *
   * @param names - The places' names; only the first {@link GEOCODE_MAX} are looked up.
   * @param city - Their city.
   * @param signal - Stops asking (what was found is kept).
   * @returns The points, and the count of names without one (failed, not found or past the limit).
   */
  lookup(names: readonly string[], city: string, signal?: AbortSignal): Promise<GeocodeResult> {
    const run = this.queue.then(() => this.run(names, city, signal));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async run(names: readonly string[], city: string, signal?: AbortSignal): Promise<GeocodeResult> {
    this.cache ??= this.file ? await readJsonOr<Record<string, GeoPoint | null>>(this.file, {}, (v): v is Record<string, GeoPoint | null> => isRecord(v)) : {};
    const cache = this.cache;
    const unique = [...new Set(names.map((n) => n.trim().slice(0, 120)).filter(Boolean))];
    const points: Record<string, GeoPoint> = {};
    let changed = false;
    let refused = false;
    for (const name of unique.slice(0, GEOCODE_MAX)) {
      const key = `${name}|${city}`.toLowerCase();
      let hit = Object.hasOwn(cache, key) ? cache[key] : undefined;
      if (hit === undefined) {
        if (refused || signal?.aborted) continue;
        const wait = this.last + GEOCODE_GAP_MS - this.clock.now();
        if (wait > 0) await this.clock.sleep(wait);
        this.last = this.clock.now();
        try {
          const p = new URLSearchParams({ q: `${name}, ${city}`, format: "jsonv2", limit: "1" });
          const res = await this.http(`${NOMINATIM_URL}?${p.toString()}`, { headers: { "User-Agent": GEOCODE_AGENT, Accept: "application/json" }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) });
          // Refused or over the limit: stop asking for this call rather than hammer the server.
          if (res.status === 429 || res.status === 403) refused = true;
          if (!res.ok) continue;
          const body = await res.json();
          const first = (Array.isArray(body) ? body[0] : undefined) as { lat?: unknown; lon?: unknown } | undefined;
          const lat = Number(first?.lat);
          const lon = Number(first?.lon);
          hit = first && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
          cache[key] = hit;
          changed = true;
        } catch {
          // A failed look is not remembered: it may work next time.
          continue;
        }
      }
      if (hit) points[name] = hit;
    }
    if (changed) {
      for (const k of Object.keys(cache).slice(0, Math.max(0, Object.keys(cache).length - GEOCODE_CACHE_MAX))) delete cache[k];
      const file = this.file;
      if (file) await kesherdSaved(file, "travel-geocode", JSON.stringify(cache)).then((kept) => (kept ? undefined : writeJsonAtomic(file, cache))).catch(() => undefined);
    }
    return { points, missing: unique.length - Object.keys(points).length };
  }
}
