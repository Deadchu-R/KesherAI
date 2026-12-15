/**
 * Nearby-airport finder and route graph loader: the shapes for airports and routes read from free public datasets
 * (OurAirports's airports.csv for airports, OpenFlights's routes.dat for the route graph; both free, no key, no paid
 * API). The finder answers "which airports are within N km of this code or these coordinates" and "where can I fly
 * from there" entirely offline, from the loaded data (task: local nearby-airport finder with radius filtering).
 */

/** One airport, from the free OurAirports dataset (public domain data). */
export interface Airport {
  /** 3-letter IATA code ("TLV"), upper case. An airport without one is not indexed (unusable in a flight search). */
  iata: string;
  /** ICAO code ("LLTL"), when the dataset has it. */
  icao?: string;
  /** The airport's name, e.g. "Ben Gurion International Airport". */
  name: string;
  /** The city or locality it serves, e.g. "Tel Aviv". */
  city?: string;
  /** ISO 3166-1 alpha-2 country code ("IL"), when the dataset has it. */
  country?: string;
  /** Latitude in decimal degrees, north positive. */
  lat: number;
  /** Longitude in decimal degrees, east positive. */
  lon: number;
  /** Elevation above sea level in feet, when the dataset has it. */
  elevationFt?: number;
  /**
   * How important the airport is, so a radius list can prefer big airports over small airfields: "large" (scheduled
   * international), "medium", "small" or "heliport/seaplane/other" (OurAirports `type`). An unknown type sorts last.
   */
  kind: AirportKind;
}

/** OurAirports' airport types, grouped into what a traveller cares about. */
export type AirportKind = "large" | "medium" | "small" | "other";

/** One direct route of the route graph: `from` flies to `to` (OpenFlights routes.dat). */
export interface Route {
  /** Origin airport, 3-letter IATA code. */
  from: string;
  /** Destination airport, 3-letter IATA code. */
  to: string;
  /** The airline's 2-letter IATA code ("LY"), when the dataset has it. */
  airline?: string;
}

/** A point to search around: either an airport code, or plain coordinates. */
export type NearbyQuery =
  | { code: string }
  | { lat: number; lon: number };

/** How a finder search is limited. */
export interface NearbyOptions {
  /** The radius in kilometers (default DEFAULT_NEARBY_KM). */
  radiusKm?: number;
  /** At most this many airports in the answer (default NEARBY_MAX, so a wide radius cannot flood the chat). */
  max?: number;
  /** Include the smallest airfields too; without it only scheduled passenger airports count (default true). */
  includeSmall?: boolean;
}

/** The default radius when none is asked: 100 km, a bit more than a big city's whole metro area. */
export const DEFAULT_NEARBY_KM = 100;

/** The most airports one nearby search returns. */
export const NEARBY_MAX = 20;

/** An airport found near the query, with how far it is. */
export interface NearbyAirport {
  airport: Airport;
  /** Great-circle distance from the query point, kilometers. */
  distanceKm: number;
}

/** The answer of a nearby search: the query's own point, and the airports inside the radius, closest first. */
export interface NearbyResult {
  /** Where the search was centered (resolved from a code, or the coordinates as given). */
  center: { lat: number; lon: number; code?: string };
  /** The radius that was used, kilometers. */
  radiusKm: number;
  /** The airports inside the radius, closest first. The airport a `code` query named is not in the list. */
  airports: NearbyAirport[];
  /** The `NEARBY_MAX` cap was hit: more airports are inside the radius than shown. */
  truncated: boolean;
}

/**
 * The loaded data, as one object the finder and the graph loader both read. Everything is in memory: a few hundred
 * thousand airports and about a million routes fit comfortably, and it is built once per process (or per explicit
 * reload), never per search.
 */
export interface AirportData {
  /** All indexed airports, by upper-case IATA code. */
  byCode: ReadonlyMap<string, Airport>;
  /** The routes, grouped by origin IATA code, so "destinations from X" is one lookup. */
  routesFrom: ReadonlyMap<string, Route[]>;
  /** Which free datasets the data came from, for the answer's "source" line. */
  sources: string[];
}

/** The dataset rows the loader reads: the airports CSV (OurAirports) and the routes CSV (OpenFlights). */
export interface DatasetRows {
  /** The airports file's text (CSV with a header row). */
  airportsCsv?: string;
  /** The routes file's text (CSV, header optional, no coordinates). */
  routesCsv?: string;
  /** Names to show as the source of the data. */
  sources?: string[];
}

/** What a route graph loader gives back: the routes of one airport and where a route leads. */
export interface RouteGraph {
  /**
   * The destinations reachable from an origin in one hop, as airports, sorted by the origin's own popularity first
   * (routes count), then by name. Airports missing from the airport dataset are skipped.
   *
   * @param from - Origin, 3-letter IATA code (case-insensitive).
   * @returns The destination airports, possibly empty.
   */
  destinations(from: string): Airport[];
  /**
   * The destinations reachable from a set of nearby airports: the union, each saying which nearby airport flies there,
   * so "fly into a nearby airport, then on" can be shown in one list.
   *
   * @param from - Nearby airports (their IATA codes).
   * @returns The destination code with the airports of `from` that fly there.
   */
  reachable(from: readonly string[]): { to: Airport; from: string[] }[];
}

/**
 * Great-circle (haversine) distance between two points, kilometers. The radius filter runs on every indexed airport,
 * so this is the finder's hot path: plain math, no tables, no dependencies.
 *
 * @param a - The first point (latitude and longitude in decimal degrees).
 * @param b - The second point.
 * @returns The distance in kilometers, 0 for the same point.
 */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
}
