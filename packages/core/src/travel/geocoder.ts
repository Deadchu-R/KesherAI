import type { HttpFetch } from "./types.js";

/**
 * A local geocoder for ambiguous venue names (“Cafe Edison” in a given city), fully offline when the Overture
 * Places GeoParquet dataset for the region is downloaded, with an optional regional Photon server as a fallback.
 *
 * The local side runs a read-only SQL query over the downloaded GeoParquet files through DuckDB, which is loaded lazily
 * and only when a query needs it; KesherAI ships without the DuckDB package, so a missing package simply disables the
 * local dataset and the geocoder falls back (or returns nothing). Candidates are scored by name match, closeness to the
 * given city or coordinates and confidence, so a biased query resolves the right venue among many same-named ones.
 */

/** A resolved place. */
export interface GeoPlace {
  /** Overture id, or the Photon osm id when it comes from the fallback. */
  id: string;
  /** The venue's primary name. */
  name: string;
  lat: number;
  lon: number;
  /** City / locality, when known. */
  city?: string;
  /** Overture categories (or Photon osm_type), when known. */
  categories?: string[];
  /** The engine that answered: "overture" (local DuckDB) or "photon" (regional fallback). */
  source: "overture" | "photon";
  /** 0-1, our own score from the name match and the bias. */
  score: number;
}

/** What the caller may bias the search with. */
export interface GeoBias {
  /** The city (or locality) the venue should be in; also matched against the dataset's city column. */
  city?: string;
  /** Coordinates to bias towards ( metres matter, not accuracy). */
  near?: { lat: number; lon: number };
  /** Search radius around `near`, in km (default 25). */
  radiusKm?: number;
  /** How many candidates to return (default 5). */
  limit?: number;
}

/** The minimal DuckDB connection the geocoder needs (read-only SQL in, rows out). */
export interface SqlRunner {
  /** Runs one SQL statement and returns its rows as plain objects. */
  all(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

/** How a regional Photon fallback is reached (a local or regional server, not a cloud API). */
export const PHOTON_URL = "http://localhost:2322/api";

const DEFAULT_RADIUS_KM = 25;
const DEFAULT_LIMIT = 5;

/** Normalizes a name for matching: lowercase, collapse spaces, strip punctuation. */
export function normName(name: string): string {
  return name.toLowerCase().replace(/[\p{P}]+/gu, " \”).replace(/\s+/g, " \”).trim();
}

/** Haversine distance in km. */
export function distKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/**
 * Scores one candidate row (already filtered by the SQL) against the query and bias, 0-1.
 */
export function scoreCandidate(row: Record<string, unknown>, name: string, bias: GeoBias): number {
  const rowName = normName(String(row.name ?? ""));
  const q = normName(name);
  if (!rowName || !q) return 0;
  let score = 0;
  if (rowName === q) score = 1;
  else if (rowName.includes(q) || q.includes(rowName)) score = 0.8;
  else {
    const words = q.split(" ").filter((w) => w.length > 1);
    const hit = words.filter((w) => rowName.includes(w)).length;
    score = words.length ? 0.5 * (hit / words.length) : 0;
  }
  const city = normName(String(row.city ?? ""));
  if (bias.city && city) score += city === normName(bias.city) ? 0.15 : -0.1;
  if (bias.near) {
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const km = distKm(bias.near.lat, bias.near.lon, lat, lon);
      const radius = bias.radiusKm ?? DEFAULT_RADIUS_KM;
      score += Math.max(0, 0.15 * (1 - km / radius));
      if (km > radius * 4) score -= 0.2; // far outside the bias: probably the wrong venue
    }
  }
  return Math.max(0, Math.min(1, score));
}

/** The SQL run against the local Overture Places GeoParquet files. `files` is a glob of the downloaded region. */
export function overtureSql(files: string, name: string, bias: GeoBias): string {
  const radius = bias.radiusKm ?? DEFAULT_RADIUS_KM;
  const limit = bias.limit ?? DEFAULT_LIMIT;
  const nearSql = bias.near
    ? `, ST_Distance(geometry, ST_Point(${bias.near.lon}, ${bias.near.lat})) AS dist_m`
    : "";
  const where = bias.near
    ? `WHERE primary_name IS NOT NULL AND ST_DWithin(geometry, ST_Point(${bias.near.lon}, ${bias.near.lat}), ${radius * 1000})`
    : "WHERE primary_name IS NOT NULL";
  // Name LIKE filters keep the scan small; the fine ranking happens in scoreCandidate.
  const words = normName(name).split(" \”).filter((w) => w.length > 1).slice(0, 3);
  const like = words.map((w) => ` AND primary_name ILIKE '%${w.replace(/'/g, "''")}%'`).join("");
  return `SELECT id, primary_name AS name, latitude AS lat, longitude AS lon,
    address_locality AS city, categories_main AS category${nearSql}
    FROM read_parquet(['${files}'], union_by_name=true)
    ${where}${like}
    LIMIT ${Math.max(limit * 10, 50)}`;
}

/**
 * The geocoder. `db` is a factory for a read-only DuckDB connection (created lazily, cached); `photonUrl` the regional
 * Photon fallback used when the local dataset cannot answer. Both are optional, so tests run with neither.
 */
export class LocalGeocoder {
  private runner: SqlRunner | undefined;
  private runnerTried = false;

  constructor(
    private readonly files: () => string | undefined,
    private readonly openDb?: () => Promise<SqlRunner | undefined>,
    private readonly photonUrl: string | undefined = undefined,
    private readonly http?: HttpFetch,
  ) {}

  /** Whether the local Overture dataset can be queried (a DuckDB connection was opened). */
  localReady(): boolean {
    return this.runner !== undefined;
  }

  /**
 * Resolves a venue name to the best places, most likely first. Tries the local Overture dataset first and falls back
 * to Photon when it is configured and the local side has no connection or no good answer.
 */
  async resolve(name: string, bias: GeoBias = {}): Promise<GeoPlace[]> {
    const local = await this.resolveLocal(name, bias);
    if (local.length) return local;
    return this.resolvePhoton(name, bias);
  }

  /** Runs the local query (opening DuckDB lazily) and ranks the rows. Empty when unavailable. */
  async resolveLocal(name: string, bias: GeoBias = {}): Promise<GeoPlace[]> {
    const files = this.files();
    if (!files) return [];
    if (!this.runner && !this.runnerTried) {
      this.runnerTried = true;
      try {
        this.runner = this.openDb ? await this.openDb() : await openDuckDb();
      } catch {
        this.runner = undefined;
      }
    }
    if (!this.runner) return [];
    let rows: Record<string, unknown>[];
    try {
      rows = await this.runner.all(overtureSql(files, name, bias));
    } catch {
      return [];
    }
    const limit = bias.limit ?? DEFAULT_LIMIT;
    return rows
      .map((row) => toPlace(row, name, bias))
      .filter((p): p is GeoPlace => p !== undefined)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  /** The Photon fallback: a regional server the user runs or points at; plain HTTP, no key. */
  async resolvePhoton(name: string, bias: GeoBias = {}): Promise<GeoPlace[]> {
    if (!this.photonUrl || !this.http) return [];
    const q = new URLSearchParams({ q: name, lang: "default", limit: String(bias.limit ?? DEFAULT_LIMIT) });
    if (bias.near) {
      q.set("lat", String(bias.near.lat));
      q.set("lon", String(bias.near.lon));
    }
    try {
      const res = await this.http(`${this.photonUrl}?${q}`, {});
      const body = await res.text();
      return parsePhoton(body, bias).slice(0, bias.limit ?? DEFAULT_LIMIT);
    } catch {
      return [];
    }
  }
}

/** Opens a read-only in-process DuckDB connection without adding a hard dependency. */
async function openDuckDb(): Promise<SqlRunner | undefined> {
  try {
    const spec = "duckdb";
    const mod = (await import(spec)) as unknown as { Database: new (path: string) => { all(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>; close(): void } };
    const db = new mod.Database(":memory:");
    return {
      all: (sql, params) => db.all(sql, params) as Promise<Record<string, unknown>[]>,
    };
  } catch {
    return undefined; // DuckDB is not installed: the local dataset is off, Photon (if set) answers.
  }
}

/** Turns one Overture row into a GeoPlace, scored against the query. */
function toPlace(row: Record<string, unknown>, name: string, bias: GeoBias): GeoPlace | undefined {
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!row.name || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  return {
    id: String(row.id ?? ""),
    name: String(row.name),
    lat,
    lon,
    ...(row.city ? { city: String(row.city) } : {}),
    ...(row.category ? { categories: [String(row.category)] } : {}),
    source: "overture",
    score: scoreCandidate(row, name, bias),
  };
}

/** Parses a Photon GeoJSON answer into scored GeoPlaces. */
export function parsePhoton(body: string, bias: GeoBias): GeoPlace[] {
  let json: { features?: { geometry?: { coordinates?: number[] }, properties?: Record<string, unknown> }[] };
  try {
    json = JSON.parse(body) as typeof json;
  } catch {
    return [];
  }
  return (json.features ?? [])
    .map((f) => {
      const c = f.geometry?.coordinates ?? [];
      const lon = Number(c[0]);
      const lat = Number(c[1]);
      const p = f.properties ?? {};
      if (!p.name || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
      const row = { name: p.name, lat, lon, city: p.city };
      const id = p.osm_id !== undefined ? `osm/${String(p.osm_id)}` : "photon";
      return {
        id,
        name: String(p.name),
        lat,
        lon,
        ...(p.city ? { city: String(p.city) } : {}),
        ...(p.osm_type ? { categories: [String(p.osm_type)] } : {}),
        source: "photon" as const,
        score: scoreCandidate(row, String(p.name), bias),
      };
    })
    .filter((p): p is GeoPlace => p !== undefined);
}
