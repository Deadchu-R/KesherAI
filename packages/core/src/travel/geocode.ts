import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile, uniqueTmp } from "../replace-file.js";
import type { HttpFetch } from "./types.js";

/**
 * Stay coordinates for the map: asks Nominatim for a stay's name + city, only when called, for the first 20 stays,
 * at most one request a second. Results (also "not found") are kept on disk so a stay is asked once. A failed lookup
 * leaves the stay without coordinates and is counted. The User-Agent names KesherAI only, no personal data.
 */

/** Most stays looked up in one call. */
export const MAX_GEOCODE_STAYS = 20;
/** Minimum gap between two requests (Nominatim's usage policy). */
export const GEOCODE_GAP_MS = 1000;
const USER_AGENT = "KesherAI-travel-map/1.0";
const ENDPOINT = "https://nominatim.openstreetmap.org/search";

/** A stay to place on the map. */
export interface GeocodeStay {
  name: string;
  city: string;
}

/** A found place. */
export interface GeocodePoint {
  lat: number;
  lon: number;
}

/** What one call did. `points[i]` is the stay's point, or null when it has none. */
export interface GeocodeResult {
  points: (GeocodePoint | null)[];
  /** Answered from the disk cache. */
  cached: number;
  /** Requests sent. */
  requested: number;
  /** Lookups that failed (network, bad answer); these are not cached, so a later call retries. */
  failed: number;
  /** Stays past the first 20, left unasked. */
  skipped: number;
}

/** Options (tests pass a fake fetch, clock and sleep). */
export interface GeocodeOptions {
  fetch: HttpFetch;
  /** Cache file (JSON). */
  cacheFile: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type Cache = Record<string, GeocodePoint | null>;

const keyOf = (s: GeocodeStay): string => `${s.name.trim()}|${s.city.trim()}`.toLowerCase();

async function readCache(file: string): Promise<Cache> {
  try {
    const data: unknown = JSON.parse(await readFile(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Cache) : {};
  } catch {
    return {};
  }
}

async function writeCache(file: string, cache: Cache): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = uniqueTmp(file);
  await writeFile(tmp, JSON.stringify(cache), "utf8");
  await replaceFile(tmp, file);
}

function pointOf(data: unknown): GeocodePoint | null | undefined {
  if (!Array.isArray(data)) return undefined;
  if (data.length === 0) return null;
  const first = data[0] as { lat?: unknown; lon?: unknown };
  const lat = Number(first?.lat);
  const lon = Number(first?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

/** Looks up the first 20 stays (paced, cached). */
export async function geocodeStays(stays: GeocodeStay[], opts: GeocodeOptions): Promise<GeocodeResult> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cache = await readCache(opts.cacheFile);
  const result: GeocodeResult = { points: [], cached: 0, requested: 0, failed: 0, skipped: 0 };
  let last = -Infinity;
  let dirty = false;
  for (const [i, stay] of stays.entries()) {
    if (i >= MAX_GEOCODE_STAYS) {
      result.skipped = stays.length - MAX_GEOCODE_STAYS;
      result.points.push(...Array.from({ length: result.skipped }, () => null));
      break;
    }
    const key = keyOf(stay);
    if (!stay.name.trim() || key in cache) {
      if (stay.name.trim()) result.cached++;
      result.points.push(cache[key] ?? null);
      continue;
    }
    const wait = last + GEOCODE_GAP_MS - now();
    if (wait > 0) await sleep(wait);
    last = now();
    result.requested++;
    const q = encodeURIComponent(`${stay.name.trim()}, ${stay.city.trim()}`);
    let point: GeocodePoint | null | undefined;
    try {
      const res = await opts.fetch(`${ENDPOINT}?format=jsonv2&limit=1&q=${q}`, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      });
      point = res.ok ? pointOf(await res.json()) : undefined;
    } catch {
      point = undefined;
    }
    if (point === undefined) {
      result.failed++;
      result.points.push(null);
      continue;
    }
    cache[key] = point;
    dirty = true;
    result.points.push(point);
  }
  if (dirty) await writeCache(opts.cacheFile, cache).catch(() => undefined);
  return result;
}
