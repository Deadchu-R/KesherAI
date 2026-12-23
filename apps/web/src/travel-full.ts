/**
 * The Travel page's full compare view: one trip's form turned into the flights and stays searches, and the one filter
 * bar's rules over both results. Pure, so it is tested alone (the view is TravelFull.tsx).
 */
import type { FlightRowData } from "./flight-filters";
import type { StayFilters } from "./stays-surface";
import { buildFlights, buildStays, type Built, type FlightsExactBody, type StaysBody } from "./travel-page";

/** One trip: the flights and where to sleep, on the same days. */
export interface FullForm {
  from: string;
  to: string;
  /** YYYY-MM-DD. */
  depart: string;
  /** YYYY-MM-DD, or "" for one way (then no stays are searched). */
  back: string;
  /** The city to stay in; "" for flights only. */
  city: string;
  adults: number;
}

/** The one filter bar. */
export interface FullFilters {
  directOnly: boolean;
  /** Highest price per night in USD. */
  maxNight?: number | undefined;
  goodRating: boolean;
  freeCancel: boolean;
}

export const noFullFilters = (): FullFilters => ({ directOnly: false, goodRating: false, freeCancel: false });

/**
 * The searches of one trip.
 *
 * @param f - The form; `origin` - the home airport used when "from" is empty.
 * @param now - The time, ms (tests).
 * @returns The flights body and, when a city and a return day are given, the stays body; or what is wrong.
 */
export function buildFull(f: FullForm, origin: string, now: number = Date.now()): Built<{ flights: FlightsExactBody; stays?: StaysBody }> {
  const flights = buildFlights({ from: f.from, to: f.to, depart: f.depart, back: f.back, flexible: false, adults: f.adults, hubs: "" }, origin, now);
  if (!flights.ok) return flights;
  const exact = flights.body.exact!;
  if (!f.city.trim() || !f.back) return { ok: true, body: { flights: exact } };
  const stays = buildStays({ city: f.city, area: "", near: "", checkin: f.depart, checkout: f.back, guests: exact.adults, type: "any", maxPrice: "" }, now);
  return stays.ok ? { ok: true, body: { flights: exact, stays: stays.body } } : stays;
}

/** @returns The flight rows the bar lets through. */
export function fullFlightRows(rows: readonly FlightRowData[], f: FullFilters): FlightRowData[] {
  return f.directOnly ? rows.filter((r) => r.out.stops === 0 && (r.back?.stops ?? 0) === 0) : [...rows];
}

/** @returns The bar's rules as the stays list's own filters. */
export function fullStayFilters(f: FullFilters): StayFilters {
  return { room: "all", nearOnly: false, freeCancel: f.freeCancel, ...(f.maxNight ? { maxPrice: f.maxNight } : {}), ...(f.goodRating ? { minRating: 8 } : {}) };
}

/** @returns How many of the bar's filters are on (shown on the phone's Filters button). */
export const fullFiltersOn = (f: FullFilters): number => [f.directOnly, !!f.maxNight, f.goodRating, f.freeCancel].filter(Boolean).length;
