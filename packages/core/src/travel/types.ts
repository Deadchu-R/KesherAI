/**
 * Travel search: shared shapes. Search only, KesherAI never books or pays (docs/WORK_LIST.md, "Travel skill").
 * Prices come from the providers in their own currency; `ils` is filled in from the Bank of Israel's daily rate.
 */

/** The cabins a search may ask for. */
export type Cabin = "economy" | "premium_economy" | "business" | "first";

/** A flight search. Airports are 3-letter IATA codes ("TLV", "FCO"); dates are "YYYY-MM-DD". */
export interface FlightQuery {
  from: string;
  to: string;
  depart: string;
  return?: string;
  adults: number;
  /**
   * Children's ages on the travel day, 0-17, like Skyscanner's "children and ages" (left out: none). Under 2 is an
   * infant on a lap; 2-11 a child; 12-17 pays as an adult on most airlines (Amadeus counts them as adults).
   */
  childAges?: number[];
  cabin: Cabin;
  /** Nearby airports too, at both ends (LHR -> any London airport; metro.ts). Left out: the asked airports only. */
  nearby?: boolean;
}

/** Most travellers in one search (adults + children), the limit the fare sites and APIs share. */
export const MAX_TRAVELLERS = 9;

/**
 * The passengers of a query in words, for headers and the Google Flights search text.
 *
 * @param q - The query (adults and children's ages).
 * @returns For example "2 adults, 2 children (8, 1)".
 */
export function passengersText(q: Pick<FlightQuery, "adults" | "childAges">): string {
  const kids = q.childAges ?? [];
  const a = `${q.adults} adult${q.adults === 1 ? "" : "s"}`;
  return kids.length ? `${a}, ${kids.length} ${kids.length === 1 ? "child" : "children"} (${kids.join(", ")})` : a;
}

/**
 * The passengers who take a seat and pay a fare: adults and children aged 2 or more (a lap infant pays only a small
 * fee). Used to turn a per-person price into a group price.
 *
 * @param q - The query.
 * @returns At least 1.
 */
export function seatedTravellers(q: Pick<FlightQuery, "adults" | "childAges">): number {
  return Math.max(1, q.adults + (q.childAges ?? []).filter((a) => a >= 2).length);
}

/** A stay search. `city` is a name ("Rome") or a 3-letter IATA city code ("ROM"). */
export interface StayQuery {
  city: string;
  checkin: string;
  checkout: string;
  guests: number;
}

/** One direction of a trip. */
export interface Leg {
  /** Local ISO time ("2027-03-12T06:10:00"). */
  departAt: string;
  arriveAt: string;
  /** Connections (0 = direct). */
  stops: number;
  /** Flying time in minutes, when the provider says. */
  minutes?: number;
  /** The connections in order (city or airport code and the wait), when the provider gives its segments. */
  layovers?: Layover[];
}

/** One connection: where (IATA airport code) and how long the wait is, minutes (when both times are known). */
export interface Layover {
  at: string;
  minutes?: number;
}

/** A flight offer as a provider gives it, with the price converted to shekels when a rate is known. */
export interface FlightOffer {
  provider: ProviderId;
  id: string;
  /** IATA airline code ("LY"). */
  airline: string;
  airlineName: string;
  /** El Al, Israir or Arkia (flagged ★ in the results). */
  israeli: boolean;
  /** The price in the provider's currency, for all passengers. */
  price: number;
  currency: string;
  /** The same price in shekels (Bank of Israel rate), when known. */
  ils?: number;
  out: Leg;
  back?: Leg;
  /** True: a checked bag is included for every passenger on every flight; false: it is not; absent: the provider does not say. */
  checkedBags?: boolean;
}

/** A stay offer (one hotel, total price for the whole stay). */
export interface StayOffer {
  provider: ProviderId;
  id: string;
  name: string;
  price: number;
  currency: string;
  ils?: number;
  nights: number;
}

/** The providers KesherAI can ask, each with the user's own key. */
export type ProviderId = "amadeus" | "duffel";

/** The minimal response a fetch gives (what `fetch` returns, narrowed so tests can fake it without a network). */
export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  /** Response headers (real `fetch` has them; fakes may leave them out). Used for `Retry-After`. */
  headers?: { get(name: string): string | null };
}

/** The request options the adapters use. */
export interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** `fetch`, or a fake in tests. */
export type HttpFetch = (url: string, init?: HttpInit) => Promise<HttpResponse>;

/** One provider behind the one interface. */
export interface TravelProvider {
  id: ProviderId;
  /** Name for people ("Amadeus"). */
  label: string;
  searchFlights(q: FlightQuery, signal?: AbortSignal): Promise<FlightOffer[]>;
  searchStays(q: StayQuery, signal?: AbortSignal): Promise<StayOffer[]>;
  /** All the legs of a multi-city trip as one ticket: the cheapest offer. Only Duffel has it. */
  searchMultiCity?(legs: ReadonlyArray<{ from: string; to: string; date: string }>, q: Pick<FlightQuery, "adults" | "childAges" | "cabin">, signal?: AbortSignal): Promise<{ price: number; currency: string; airline: string } | undefined>;
}

/** Why a search could not run or finish. `message` is safe to show: it never holds a key. */
export class TravelError extends Error {
  /**
   * @param code - What kind of problem.
   * @param message - What to tell the user.
   */
  constructor(
    public readonly code: "no-key" | "bad-input" | "unsupported" | "http" | "rate-limited",
    message: string,
  ) {
    super(message);
    this.name = "TravelError";
  }
}

/** Parses an ISO-8601 duration ("PT5H30M", "P1DT2H") to minutes. @returns Minutes, or undefined when it is not one. */
export function isoMinutes(d: unknown): number | undefined {
  const m = typeof d === "string" ? /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(d) : null;
  if (!m) return undefined;
  return Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** @returns Minutes from one local ISO time to another at the same airport (the offset is ignored: both are local there). */
export function localGapMinutes(from: string, to: string): number | undefined {
  const t = (v: string) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? Date.parse(`${v.slice(0, 16)}:00Z`) : NaN);
  const m = (t(to) - t(from)) / 60_000;
  return Number.isFinite(m) && m >= 0 ? Math.round(m) : undefined;
}

/**
 * The connections of a leg from its segments: where each segment lands (but the last) and the wait until the next one leaves.
 *
 * @param segs - The segments in order: the airport each lands at, its local arrival time and its local departure time.
 * @returns The layovers (empty for a direct leg).
 */
export function layoversOf(segs: ReadonlyArray<{ lands: string; arriveAt: string; departAt: string }>): Layover[] {
  const out: Layover[] = [];
  for (let i = 0; i < segs.length - 1; i++) {
    const at = segs[i]!.lands.toUpperCase();
    if (!/^[A-Z]{3}$/.test(at)) continue;
    const minutes = localGapMinutes(segs[i]!.arriveAt, segs[i + 1]!.departAt);
    out.push({ at, ...(minutes !== undefined ? { minutes } : {}) });
  }
  return out;
}

/** @returns The value as an object, or an empty one (for reading provider JSON without trusting it). */
export function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** @returns The value as an array, or an empty one. */
export function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** @returns The value as a string, or "". */
export function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/** The nights between two "YYYY-MM-DD" dates. */
export function nightsBetween(checkin: string, checkout: string): number {
  return Math.max(1, Math.round((Date.parse(`${checkout}T00:00:00Z`) - Date.parse(`${checkin}T00:00:00Z`)) / 86_400_000));
}
