/**
 * TR-6: stay coordinates via Nominatim (OpenStreetMap).
 *
 * Looks up a stay's name + city only when called (the map will call it later).
 * At most one request a second, a KesherAI User-Agent with no personal data,
 * results kept on disk. A failed lookup leaves the stay without coordinates
 * and is counted. No UI, no dependency.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { HttpFetch } from "./types.js";

/** Nominatim's usage policy: at most one request per second. */
export const NOMINATIM_MIN_INTERVAL_MS = 1000;

/** Only the first this many stays are looked up per call. */
export const MAX_STAYS_PER_CALL = 20;

/** KesherAI User-Agent: no personal data, no email. */
export const GEOCODER_USER_AGENT = "KesherAI/1.0 (travel stay map; https://kesherai.local)";

export interface GeocodeResult {
  lat: number;
  lng: number;
}

export interface GeocodeStats {
  /** Stays looked up in this call (at most {@link MAX_STAYS_PER_CALL}). */
  lookedUp: number;
  /** Stays that got coordinates (fresh or from cache). */
  found: number;
  /** Lookups that failed and left the stay without coordinates. */
  failed: number;
  /** Lookups served from the cache (no request made). */
  cached: number;
}

export interface GeocodeOptions {
  /** Base URL for Nominatim; defaults to the public server. */
  baseUrl?: string;
  /** Fetch implementation; defaults to the global fetch. */
  fetch?: HttpFetch;
  /** Disk cache file; when omitted, only the in-memory cache is used. */
  cachePath?: string;
  /** Minimum gap between requests in ms; defaults to 1000. */
  minIntervalMs?: number;
  /** Sleep implementation; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Clock; defaults to Date.now. */
  now?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Cache key: name + city, normalised so case/space variants share an entry. */
export function geocodeCacheKey(name: string, city: string): string {
  const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");
  return `${norm(name)}|${norm(city)}`;
}

interface GeocodeCache {
  entries: Record<string, GeocodeResult | null>;
}

async function loadCache(path: string): Promise<GeocodeCache> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<GeocodeCache>;
    if (parsed && typeof parsed.entries === "object" && parsed.entries !== null) {
      return { entries: parsed.entries as Record<string, GeocodeResult | null> };
    }
  } catch {
    // Missing or corrupt cache: start empty.
  }
  return { entries: {} };
}

async function saveCache(path: string, cache: GeocodeCache): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(cache, null, 2), "utf8");
}

/**
 * Look up one stay's coordinates by name + city. Returns null when not found
 * or on any error (network, bad JSON, no results). Never throws.
 */
export async function geocodeStay(
  name: string,
  city: string,
  options: GeocodeOptions = {},
): Promise<GeocodeResult | null> {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const baseUrl = (options.baseUrl ?? "https://nominatim.openstreetmap.org").replace(/\/$/, "");
  const query = encodeURIComponent(`${name.trim()} ${city.trim()}`);
  const url = `${baseUrl}/search?format=jsonv2&limit=1&q=${query}`;
  try {
    const res = await fetchFn(url, {
      headers: { "User-Agent": GEOCODER_USER_AGENT, Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ lat?: unknown; lon?: unknown }>;
    const first = Array.isArray(data) ? data[0] : undefined;
    if (!first) return null;
    const lat = Number(first.lat);
    const lng = Number(first.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  } catch {
    return null;
  }
}

/**
 * Look up coordinates for stays (name + city), at most the first
 * {@link MAX_STAYS_PER_CALL}. Requests are paced at most one per second
 * (skipped for cache hits), results are kept in memory and, when
 * `cachePath` is given, on disk. A failed lookup leaves the stay without
 * coordinates and is counted in the returned stats.
 */
export async function geocodeStays(
  stays: ReadonlyArray<{ name: string; city: string }>,
  options: GeocodeOptions = {},
): Promise<{ results: Array<GeocodeResult | null>; stats: GeocodeStats }> {
  const minIntervalMs = options.minIntervalMs ?? NOMINATIM_MIN_INTERVAL_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const fetchFn = options.fetch ?? globalThis.fetch;
  const baseUrl = (options.baseUrl ?? "https://nominatim.openstreetmap.org").replace(/\/$/, "");

  const batch = stays.slice(0, MAX_STAYS_PER_CALL);
  const cache: GeocodeCache = options.cachePath ? await loadCache(options.cachePath) : { entries: {} };
  const dirty = new Set<string>();
  let lastRequestAt = Number.NEGATIVE_INFINITY;

  const stats: GeocodeStats = { lookedUp: batch.length, found: 0, failed: 0, cached: 0 };
  const results: Array<GeocodeResult | null> = [];

  for (const stay of batch) {
    const key = geocodeCacheKey(stay.name, stay.city);
    if (key in cache.entries) {
      const hit = cache.entries[key] ?? null;
      if (hit) stats.found++;
      else stats.failed++;
      stats.cached++;
      results.push(hit);
      continue;
    }

    const waitMs = minIntervalMs - (now() - lastRequestAt);
    if (waitMs > 0) await sleep(waitMs);
    lastRequestAt = now();

    const query = encodeURIComponent(`${stay.name.trim()} ${stay.city.trim()}`);
    const url = `${baseUrl}/search?format=jsonv2&limit=1&q=${query}`;
    let result: GeocodeResult | null = null;
    try {
      const res = await fetchFn(url, {
        headers: { "User-Agent": GEOCODER_USER_AGENT, Accept: "application/json" },
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{ lat?: unknown; lon?: unknown }>;
        const first = Array.isArray(data) ? data[0] : undefined;
        if (first) {
          const lat = Number(first.lat);
          const lng = Number(first.lon);
          if (Number.isFinite(lat) && Number.isFinite(lng)) result = { lat, lng };
        }
      }
    } catch {
      result = null;
    }

    cache.entries[key] = result;
    dirty.add(key);
    if (result) stats.found++;
    else stats.failed++;
    results.push(result);
  }

  if (options.cachePath && dirty.size > 0) await saveCache(options.cachePath, cache);
  return { results, stats };
}
