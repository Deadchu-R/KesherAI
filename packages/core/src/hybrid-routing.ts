/**
 * Hybrid routing algorithm with isochrones for multi-modal public transport planning.
 *
 * Combines private transport (car, ride-share) with public transit by computing
 * reachable areas (isochrones) from origin/destination and finding optimal transfer
 * points at transit hubs within those areas. Supports natural language constraints
 * like "10 min drive from origin, 15 min pickup radius at destination".
 *
 * Research: docs/research/gemini/gemini-2026-12-01-public-transport-mcp.md
 */

/** A geographic point (WGS84). */
export interface GeoPoint {
  lat: number;
  lon: number;
}

/** An isochrone polygon representing reachable area within a time budget. */
export interface Isochrone {
  /** The center point used to compute this isochrone. */
  center: GeoPoint;
  /** Time budget in minutes. */
  minutes: number;
  /** Transport mode used to compute reachability. */
  mode: "drive" | "walk" | "transit";
  /** Polygon vertices defining the reachable boundary. */
  polygon: GeoPoint[];
}

/** A transit hub (station, terminal) that can serve as a transfer point. */
export interface TransitHub {
  id: string;
  name: string;
  location: GeoPoint;
  /** Types of transit available at this hub. */
  modes: ("bus" | "train" | "light_rail" | "subway")[];
}

/** A segment of a hybrid route. */
export interface RouteSegment {
  mode: "drive" | "walk" | "transit";
  /** Start point of this segment. */
  from: GeoPoint;
  /** End point of this segment. */
  to: GeoPoint;
  /** Duration in minutes. */
  durationMinutes: number;
  /** Distance in meters. */
  distanceMeters: number;
  /** For transit segments: the line/route name. */
  transitLine?: string;
}

/** A complete hybrid route combining private and public transport. */
export interface HybridRoute {
  /** Total duration in minutes. */
  totalDurationMinutes: number;
  /** Total distance in meters. */
  totalDistanceMeters: number;
  /** Ordered segments from origin to destination. */
  segments: RouteSegment[];
  /** The transit hub where mode transfer occurs. */
  transferHub: TransitHub;
  /** Score for ranking routes (lower is better). */
  score: number;
}

/** Constraints for hybrid route planning. */
export interface HybridRouteConstraints {
  /** Origin point. */
  origin: GeoPoint;
  /** Destination point. */
  destination: GeoPoint;
  /** Maximum time (minutes) for private transport from origin to a transit hub. */
  originIsochroneMinutes: number;
  /** Maximum time (minutes) for private transport from a transit hub to destination. */
  destinationIsochroneMinutes: number;
  /** Transport mode for the origin leg. */
  originMode: "drive" | "walk";
  /** Transport mode for the destination leg. */
  destinationMode: "drive" | "walk";
  /** Optional: preferred transit modes to prioritize. */
  preferredTransitModes?: ("bus" | "train" | "light_rail" | "subway")[];
}

/**
 * Computes an isochrone polygon for a given point and time budget.
 *
 * In production, this would call Valhalla, OpenRouteService, or Mapbox Isochrone API.
 * This implementation provides the interface contract and a simplified fallback.
 *
 * @param center - The origin point for the isochrone.
 * @param minutes - Time budget in minutes.
 * @param mode - Transport mode (affects road network vs pedestrian paths).
 * @returns An isochrone polygon representing the reachable area.
 */
export async function computeIsochrone(
  center: GeoPoint,
  minutes: number,
  mode: "drive" | "walk" | "transit",
): Promise<Isochrone> {
  // Placeholder: in production, replace with actual API call to Valhalla/ORS/Mapbox.
  // For now, return a simple circular approximation based on average speed.
  const avgSpeedKmH = mode === "drive" ? 30 : mode === "walk" ? 5 : 25;
  const radiusKm = (avgSpeedKmH * minutes) / 60;
  const points = 12;
  const polygon: GeoPoint[] = [];
  for (let i = 0; i < points; i++) {
    const angle = (2 * Math.PI * i) / points;
    const latOffset = (radiusKm / 111.32) * Math.cos(angle);
    const lonOffset = (radiusKm / (111.32 * Math.cos((center.lat * Math.PI) / 180))) * Math.sin(angle);
    polygon.push({ lat: center.lat + latOffset, lon: center.lon + lonOffset });
  }
  return { center, minutes, mode, polygon };
}

/**
 * Finds transit hubs within an isochrone polygon.
 *
 * In production, this queries a GTFS database or transit API.
 *
 * @param isochrone - The reachable area to search within.
 * @param hubs - Available transit hubs to filter.
 * @returns Hubs whose location falls inside the isochrone polygon.
 */
export function findHubsInIsochrone(isochrone: Isochrone, hubs: TransitHub[]): TransitHub[] {
  return hubs.filter((h) => pointInPolygon(h.location, isochrone.polygon));
}

/**
 * Tests whether a point lies inside a polygon using ray casting.
 *
 * @param point - The point to test.
 * @param polygon - The polygon vertices (closed or open ring).
 * @returns True if the point is inside the polygon.
 */
export function pointInPolygon(point: GeoPoint, polygon: GeoPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i]!.lon,
      yi = polygon[i]!.lat;
    const xj = polygon[j]!.lon,
      yj = polygon[j]!.lat;
    const intersect = yi > point.lat !== yj > point.lat && point.lon < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Plans hybrid routes combining private transport legs with public transit.
 *
 * Algorithm:
 * 1. Compute origin isochrone (e.g., 10 min drive from home).
 * 2. Compute destination isochrone (e.g., 15 min pickup radius from office).
 * 3. Find transit hubs within each isochrone.
 * 4. For each pair of origin-hub and destination-hub, compute transit connection.
 * 5. Rank routes by total duration and user preferences.
 *
 * @param constraints - The routing constraints (origin, destination, time budgets).
 * @param availableHubs - Transit hubs to consider as transfer points.
 * @returns Ranked list of hybrid routes, best first.
 */
export async function planHybridRoute(
  constraints: HybridRouteConstraints,
  availableHubs: TransitHub[],
): Promise<HybridRoute[]> {
  const [originIso, destIso] = await Promise.all([
    computeIsochrone(constraints.origin, constraints.originIsochroneMinutes, constraints.originMode),
    computeIsochrone(constraints.destination, constraints.destinationIsochroneMinutes, constraints.destinationMode),
  ]);

  const originHubs = findHubsInIsochrone(originIso, availableHubs);
  const destHubs = findHubsInIsochrone(destIso, availableHubs);

  const routes: HybridRoute[] = [];
  for (const oh of originHubs) {
    for (const dh of destHubs) {
      if (oh.id === dh.id) continue;
      // Estimate transit segment duration (placeholder: real impl uses OTP/GTFS).
      const transitDuration = estimateTransitDuration(oh, dh, constraints.preferredTransitModes);
      const originLegDuration = haversineMinutes(constraints.origin, oh.location, constraints.originMode);
      const destLegDuration = haversineMinutes(dh.location, constraints.destination, constraints.destinationMode);
      const total = originLegDuration + transitDuration + destLegDuration;
      routes.push({
        totalDurationMinutes: Math.round(total),
        totalDistanceMeters: 0, // filled by real router
        segments: [
          {
            mode: constraints.originMode,
            from: constraints.origin,
            to: oh.location,
            durationMinutes: Math.round(originLegDuration),
            distanceMeters: 0,
          },
          {
            mode: "transit",
            from: oh.location,
            to: dh.location,
            durationMinutes: Math.round(transitDuration),
            distanceMeters: 0,
          },
          {
            mode: constraints.destinationMode,
            from: dh.location,
            to: constraints.destination,
            durationMinutes: Math.round(destLegDuration),
            distanceMeters: 0,
          },
        ],
        transferHub: oh,
        score: total,
      });
    }
  }

  routes.sort((a, b) => a.score - b.score);
  return routes;
}

/**
 * Estimates transit duration between two hubs.
 * Placeholder: in production, query OpenTripPlanner or GTFS feed.
 */
function estimateTransitDuration(
  from: TransitHub,
  to: TransitHub,
  _preferred?: ("bus" | "train" | "light_rail" | "subway")[],
): number {
  const distKm = haversineKm(from.location, to.location);
  // Rough heuristic: 30 km/h average for urban transit including stops.
  return (distKm / 30) * 60 + 5; // +5 min transfer/wait buffer
}

/** Straight-line distance in km between two points. */
function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

/** Estimates travel time in minutes for a leg based on mode and distance. */
function haversineMinutes(from: GeoPoint, to: GeoPoint, mode: "drive" | "walk"): number {
  const km = haversineKm(from, to);
  const speedKmH = mode === "drive" ? 30 : 5;
  return (km / speedKmH) * 60;
}