import type { AgentTool } from "@kesher/agent";
import { BEST_MAX_OPTIONS, rankBest, type BestCandidate, type BestInput, type BestResult } from "./best-option.js";
import type { FlightRow, FlightRowsResult } from "./flight-sites.js";
import { WEATHER_CREDIT, type TripWeather } from "./weather.js";

/**
 * Runs a "best option" comparison: the one place that searches each trip and ranks them, shared by the Travel page's
 * `POST /api/travel/best` (routes/travel-page.ts) and the chat tool `travel_best_option` (tools.ts), so both give the
 * same answer. Each trip is searched with the chat's own `travel_search_flights` one after the other (the private
 * browser is never shared), while the weather of every trip is asked from Open-Meteo at the same time.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z]{3}$/;

/** A checked comparison: the origin, the travellers, the sources and the 2-6 trips. */
export interface BestQuery {
  from?: string;
  adults: number;
  sources?: string[];
  options: BestCandidate[];
}

/**
 * Checks the body of `POST /api/travel/best`.
 *
 * @param body - `{ from?, adults?, sources?, options: [{ to, depart, return?, city? }] }`.
 * @returns The checked parts, or the reason it is refused.
 */
export function cleanBestBody(body: unknown): BestQuery | { error: string } {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const list = Array.isArray(b.options) ? b.options : [];
  if (list.length < 2 || list.length > BEST_MAX_OPTIONS) return { error: `Pick 2 to ${BEST_MAX_OPTIONS} trips to compare.` };
  const options: BestCandidate[] = [];
  for (const raw of list) {
    const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const to = typeof o.to === "string" && CODE.test(o.to) ? o.to.toUpperCase() : undefined;
    const depart = typeof o.depart === "string" && DAY.test(o.depart) && !Number.isNaN(Date.parse(o.depart)) ? o.depart : undefined;
    const back = o.return === undefined || o.return === "" ? undefined : typeof o.return === "string" && DAY.test(o.return) && o.return >= (depart ?? "") ? o.return : null;
    if (!to || !depart || back === null) return { error: "Each trip needs a 3-letter destination code and dates (the return not before the departure)." };
    const city = typeof o.city === "string" ? o.city.replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 60) : "";
    options.push({ to, depart, ...(back ? { return: back } : {}), ...(city ? { city } : {}) });
  }
  const from = typeof b.from === "string" && CODE.test(b.from) ? b.from.toUpperCase() : undefined;
  const adults = Math.min(9, Math.max(1, Math.round(Number(b.adults)) || 1));
  const sources = Array.isArray(b.sources) ? b.sources.filter((x): x is string => typeof x === "string").slice(0, 8) : undefined;
  return { ...(from ? { from } : {}), adults, ...(sources?.length ? { sources } : {}), options };
}

/**
 * The trips of a chat request: every destination on every date pair (destinations × dates), the way the Travel page's
 * "Best option" builds them. Codes are upper-cased and de-duplicated; a date pair with a bad day is refused.
 *
 * @param destinations - 3-letter airport or city codes.
 * @param dates - The date pairs (`depart`, optional `return`).
 * @returns The trips for {@link cleanBestBody}'s `options` (not yet checked for the 2-6 count).
 */
export function bestTrips(destinations: unknown, dates: unknown): Array<{ to: unknown; depart: unknown; return?: unknown }> {
  const codes = [...new Set((Array.isArray(destinations) ? destinations : []).filter((c): c is string => typeof c === "string").map((c) => c.trim().toUpperCase()))];
  const pairs = (Array.isArray(dates) ? dates : []).map((p) => (p && typeof p === "object" ? (p as Record<string, unknown>) : {}));
  // Bounded before multiplying, so a long list never builds a large array (the count is checked after).
  const trips: Array<{ to: unknown; depart: unknown; return?: unknown }> = [];
  for (const to of codes.slice(0, BEST_MAX_OPTIONS + 1)) {
    for (const p of pairs.slice(0, BEST_MAX_OPTIONS + 1)) trips.push({ to, depart: p.depart, ...(p.return !== undefined ? { return: p.return } : {}) });
  }
  return trips;
}

/** @returns The total flying time of a row, or undefined when a leg does not say. */
const rowMinutes = (r: FlightRow): number | undefined => (r.out.minutes === undefined || (r.back && r.back.minutes === undefined) ? undefined : r.out.minutes + (r.back?.minutes ?? 0));

/**
 * Searches every trip of a checked comparison and ranks them.
 *
 * @param q - The checked comparison ({@link cleanBestBody}).
 * @param flights - The chat's `travel_search_flights` tool.
 * @param weather - The Open-Meteo lookups (none: ranked without weather).
 * @param signal - Stops the searches (a closed connection, a stopped chat turn).
 * @returns The ranked trips, what was not found, and the weather credit.
 */
export async function runBest(q: BestQuery, flights: AgentTool, weather: TripWeather | undefined, signal: AbortSignal): Promise<BestResult> {
  const errors: string[] = [];
  // The weather of every trip at once (Open-Meteo is quick); a failure only leaves that trip without a weather score.
  const weathers = Promise.all(q.options.map(async (o) => {
    if (!weather) return undefined;
    try {
      const place = await weather.place(o.to, o.city, signal);
      if (!place) return undefined;
      const end = o.return ?? new Date(Date.parse(`${o.depart}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
      return await weather.forTrip(place, o.depart, end, signal);
    } catch {
      return undefined;
    }
  }));
  const found: BestInput[] = [];
  for (const o of q.options) {
    if (signal.aborted) break;
    const input = { ...(q.from ? { from: q.from } : {}), to: o.to, depart: o.depart, ...(o.return ? { return: o.return } : {}), adults: q.adults, ...(q.sources ? { sources: q.sources } : {}) };
    const out = await flights.run(input, { signal, recordChange: () => undefined }).catch(() => ({ output: "Error: the search failed." }) as { output: string; surface?: { kind: string; data: unknown } });
    const data = out.surface?.kind === "flight-offers" ? (out.surface.data as FlightRowsResult) : undefined;
    const row = data?.rows[0];
    if (!row) errors.push(`${o.to} ${o.depart}: ${out.output.startsWith("Error:") ? out.output.slice(6).trim() : "no flights found"}`);
    const minutes = row ? rowMinutes(row) : undefined;
    found.push({ ...o, ...(row ? { price: { amount: row.price, currency: row.currency, ...(row.ils !== undefined ? { ils: row.ils } : {}) }, stops: Math.max(row.out.stops, row.back?.stops ?? 0), ...(row.airline ? { airline: row.airline } : {}), ...(minutes !== undefined ? { minutes } : {}) } : {}) });
  }
  const ws = await weathers;
  return { options: rankBest(found.map((f, i) => (ws[i] ? { ...f, weather: ws[i] } : f))), errors, weatherCredit: WEATHER_CREDIT };
}
