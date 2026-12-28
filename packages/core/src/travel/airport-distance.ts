/**
 * Great-circle distance between points, and the nearest airports of a point.
 *
 * The maths half of TR-8: the airport list is passed in by the caller (a data file or a download
 * lands later); this module only measures and sorts, so it needs no data and no network.
 */

/** A point on Earth, in degrees. */
export interface GeoPoint {
  /** Latitude, -90..90. */
  lat: number;
  /** Longitude, -180..180. */
  lon: number;
}

/** An airport with a position: its IATA code, its name, and where it is. */
export interface Airport extends GeoPoint {
  /** 3-letter IATA code, e.g. "TLV". */
  code: string;
  /** Airport name, e.g. "Ben Gurion". */
  name: string;
}

/** One airport with its distance from the searched point. */
export interface NearestAirport extends Airport {
  /** Great-circle distance from the point, in kilometres. */
  distanceKm: number;
}

/** Options for {@link nearestAirports}. */
export interface NearestAirportsOptions {
  /** Keep only airports at most this far away, in kilometres. Default: no limit. */
  maxKm?: number;
  /** Keep at most this many, nearest first. Default: all that pass `maxKm`. */
  limit?: number;
}

/** Mean Earth radius in kilometres (IUGG). */
const EARTH_RADIUS_KM = 6371.0088;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle distance between two points, in kilometres (haversine formula).
 *
 * @param a - First point.
 * @param b - Second point.
 * @returns The distance in kilometres, 0 for the same point.
 */
export function greatCircleKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The airports nearest to a point, nearest first.
 *
 * @param point - The point to measure from.
 * @param airports - The airports to search in; the list is passed in, not loaded here.
 * @param options - `maxKm` drops airports farther than it, `limit` caps the result.
 * @returns The matching airports with their `distanceKm`, sorted by distance.
 */
export function nearestAirports(
  point: GeoPoint,
  airports: readonly Airport[],
  options: NearestAirportsOptions = {},
): NearestAirport[] {
  const { maxKm = Number.POSITIVE_INFINITY, limit } = options;
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) {
    throw new RangeError(`point must be finite, got lat=${point.lat} lon=${point.lon}`);
  }
  if (point.lat < -90 || point.lat > 90 || point.lon < -180 || point.lon > 180) {
    throw new RangeError(`point out of range: lat=${point.lat} lon=${point.lon}`);
  }
  if (maxKm < 0) throw new RangeError(`maxKm must be >= 0, got ${maxKm}`);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    throw new RangeError(`limit must be a non-negative integer, got ${limit}`);
  }
  return airports
    .map((airport) => ({ ...airport, distanceKm: greatCircleKm(point, airport) }))
    .filter((airport) => airport.distanceKm <= maxKm)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit ?? undefined);
}
