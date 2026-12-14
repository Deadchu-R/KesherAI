import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

type Point = { lat: number; lon: number };
/** Venue name with optional locality and proximity preferences in degrees. */
export type VenueQuery = { name: string; city?: string; near?: Point };
/** A ranked point of interest and its regional data source. */
export type Venue = Point & { name: string; city: string | null; source: "overture" | "photon" };

function valid(point: Point): boolean {
  return Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lon) && Math.abs(point.lon) <= 180;
}

function distance(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  return Math.sin((a.lat - b.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((a.lon - b.lon) * rad / 2) ** 2;
}

function literal(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

/** Build a bounded search over resolved regional files, ranking before truncating. */
export function venueSql(files: string[], query: VenueQuery): string {
  const name = literal(query.name.trim());
  const city = literal(query.city?.trim() ?? "");
  const near = query.near;
  if (near && !valid(near)) throw new Error("Invalid coordinates");
  const proximity = near ? `pow(sin(radians(lat - (${near.lat})) / 2), 2) +
    cos(radians(lat)) * cos(radians(${near.lat})) * pow(sin(radians(lon - (${near.lon})) / 2), 2)` : "lat * 0";
  return `SET autoinstall_known_extensions = false;
SET autoload_known_extensions = false;
WITH places AS (
  SELECT names."primary" AS name, addresses[1].locality AS city,
    bbox.ymin AS lat, bbox.xmin AS lon
  FROM read_parquet([${files.map(literal).join(", ")}])
)
SELECT name, city, lat, lon FROM places
WHERE instr(lower(name), lower(${name})) > 0
  AND lat BETWEEN -90 AND 90 AND lon BETWEEN -180 AND 180
ORDER BY lower(trim(name)) = lower(${name}) DESC,
  coalesce(lower(trim(city)) = nullif(lower(${city}), ''), false) DESC,
  (${proximity}), name, city, lat, lon LIMIT 10;`;
}

/** Local Overture Places files and optional loopback Photon service. */
export type VenueRegion = { files: string[]; photonPort?: number };

async function regionalFile(file: string): Promise<string> {
  const local = (path: string) => !/^(?:[\\/]{2}|[a-z]+:\/\/)|[*?[\]\r\n]/i.test(path)
    && /\.parquet$/i.test(path);
  if (!local(file)) throw new Error("Expected a local Parquet file");
  const path = await realpath(file);
  if (!local(path)) throw new Error("Expected a local Parquet file");
  return path;
}

async function photon(query: VenueQuery, port: number): Promise<Venue[]> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid Photon port");
  const url = new URL(`http://127.0.0.1:${port}/api/`);
  url.searchParams.set("q", [query.name.trim(), query.city?.trim()].filter(Boolean).join(" "));
  url.searchParams.set("limit", "10");
  if (query.near) {
    url.searchParams.set("lat", String(query.near.lat));
    url.searchParams.set("lon", String(query.near.lon));
  }
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Regional Photon returned ${response.status}`);
  const data = await response.json() as { features: {
    geometry?: { coordinates?: number[] }; properties?: { name?: string; city?: string };
  }[] };
  const matches: Venue[] = [];
  for (const feature of data.features) {
    const [lon, lat] = feature.geometry?.coordinates ?? [];
    const { name, city } = feature.properties ?? {};
    if (typeof name === "string" && name.trim() && lon != null && lat != null && valid({ lon, lat })) {
      matches.push({ name, city: typeof city === "string" ? city : null, lon, lat, source: "photon" });
    }
  }
  const preferred = (place: Venue) => Number(!!query.city &&
    place.city?.trim().toLowerCase() === query.city.trim().toLowerCase());
  const near = query.near;
  return matches.sort((a, b) => preferred(b) - preferred(a) ||
    (near ? distance(a, near) - distance(b, near) : 0)).slice(0, 10);
}

/**
 * Search the region's downloaded Overture Places shards for a venue name.
 * The first result is the best match. Only an empty search uses the optional local Photon port.
 */
export async function geocodeVenue(region: VenueRegion, query: VenueQuery): Promise<Venue[]> {
  if (!query.name.trim()) return [];
  if (!region.files.length) throw new Error("Missing regional Places files");
  const files = await Promise.all(region.files.map(regionalFile));
  const sql = venueSql(files, query);
  const { stdout } = await promisify(execFile)("duckdb", [
    "-init", process.platform === "win32" ? "NUL" : "/dev/null",
    "-batch", "-bail", "-json", ":memory:", "-c", sql,
  ], { timeout: 30000, windowsHide: true });
  const rows: Omit<Venue, "source">[] = JSON.parse(stdout.trim() || "[]");
  if (!rows.length && region.photonPort !== undefined) return photon(query, region.photonPort);
  return rows.map(row => ({ ...row, source: "overture" }));
}
