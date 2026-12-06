/**
 * What "☆ Save" sends for a flight or stay card (`POST /api/travel/saved`, core saved.ts checks it again). Pure and
 * tiny, so the chat surfaces that show the button load almost nothing for it.
 */
import { seatsOf, type FlightRowData, type FlightRowsData } from "./flight-filters";
import type { StayCardData, StaysData } from "./stays-surface";
import type { TourCardData, ToursData } from "./tours-surface";

/** The sources whose flight prices are per passenger (flight-filters.ts). */
const PER_PERSON = new Set(["travelpayouts", "google", "skyscanner", "kayak"]);

/**
 * What "☆ Save" sends for a flight option.
 *
 * @param r - The row.
 * @param data - The search it came from.
 */
export function flightSaveBody(r: FlightRowData, data: Pick<FlightRowsData, "query">): Record<string, unknown> {
  const q = data.query;
  return {
    kind: "flight",
    query: { from: q.from, to: q.to, depart: q.depart, ...(q.return ? { return: q.return } : {}), adults: q.adults, ...(q.childAges?.length ? { child_ages: q.childAges } : {}), cabin: q.cabin },
    card: { name: r.airline, source: r.source, price: r.price, currency: r.currency, ...(r.ils !== undefined ? { ils: r.ils } : {}), perPerson: PER_PERSON.has(r.source), people: seatsOf(q), out: r.out, ...(r.back ? { back: r.back } : {}), ...(r.bags !== undefined ? { bags: r.bags } : {}), ...(r.url ? { url: r.url } : {}) },
  };
}

/**
 * What "☆ Save" sends for a stay (prices in USD for the whole stay).
 *
 * @param s - The stay.
 * @param d - The search it came from.
 */
export function staySaveBody(s: StayCardData, d: Pick<StaysData, "query">): Record<string, unknown> | undefined {
  const total = s.total ?? (s.perNight !== undefined ? s.perNight * d.query.nights : undefined);
  if (total === undefined) return undefined;
  return {
    kind: "stay",
    query: { city: d.query.city, checkin: d.query.checkin, checkout: d.query.checkout, guests: d.query.guests },
    card: { name: s.name, source: s.site, price: Math.round(total * 100) / 100, currency: "USD", people: d.query.guests, nights: d.query.nights, ...(s.rating !== undefined ? { rating: s.rating } : {}), url: s.url },
  };
}

/**
 * What "☆ Save" sends for a tour (USD per person; the sites' 0-5 stars doubled to the /10 scale of stays).
 *
 * @param t - The tour.
 * @param d - The search it came from.
 * @returns The body, or undefined when the tour has no price (nothing to compare).
 */
export function tourSaveBody(t: TourCardData, d: Pick<ToursData, "query">): Record<string, unknown> | undefined {
  if (t.price === undefined) return undefined;
  return {
    kind: "tour",
    query: { city: d.query.city, ...(d.query.date ? { date: d.query.date } : {}) },
    card: { name: t.name, source: t.site, price: t.price, currency: "USD", perPerson: true, people: 1, ...(t.rating !== undefined ? { rating: Math.round(t.rating * 20) / 10 } : {}), ...(t.durationH !== undefined ? { hours: t.durationH } : {}), url: t.url },
  };
}
