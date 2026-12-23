import type { FlightRow } from "./flight-sites.js";
import { TravelError, type FlightQuery } from "./types.js";

/**
 * Multi-city trips (2-5 one-way legs). Each leg is priced on its own with the sources KesherAI already has, so the total
 * is of SEPARATE tickets; a Duffel key can also price all the legs as one ticket. Search only, never booking. Pure: the
 * caller gives the function that prices one leg.
 */

/** The fewest and most legs a trip may have. */
export const MIN_LEGS = 2;
export const MAX_LEGS = 5;

/** One leg. */
export interface TripLeg {
  from: string;
  to: string;
  /** YYYY-MM-DD. */
  date: string;
}

/** Why the user should look twice before buying: shown in the page's words and told to the model. */
export type MultiWarning = "separate-tickets" | "same-day" | "surface-gap" | "missing-price";

/** A leg with its cheapest price, when one was found. */
export interface PricedLeg extends TripLeg {
  /** USD. */
  price?: number;
  ils?: number;
  airline?: string;
  source?: string;
  url?: string;
  stops?: number;
  /** Why there is no price (safe to show). */
  error?: string;
}

/** All the legs as one ticket (Duffel `slices`). */
export interface SingleTicket {
  price: number;
  currency: string;
  airline: string;
}

/** A link to one site's own multi-city search. The formats are not all verified against the live sites. */
export interface MultiCityLink {
  site: "google" | "skyscanner" | "kayak";
  url: string;
}

/** What a multi-city search gives. */
export interface MultiCityResult {
  multi: true;
  legs: PricedLeg[];
  adults: number;
  /** The sum of the legs in USD, only when every leg has a price. */
  total?: number;
  totalIls?: number;
  ticket?: SingleTicket;
  warnings: MultiWarning[];
  links: MultiCityLink[];
  errors: string[];
  fetchedAt: number;
}

/**
 * Checks the legs of a multi-city trip.
 *
 * @param raw - A list of `{ from, to, date }` (`depart` is read too); `from` of the first leg may be left out.
 * @param origin - The default departure airport.
 * @param today - "YYYY-MM-DD"; no leg may be earlier.
 * @returns The legs in the given order.
 * @throws TravelError "bad-input": not 2-5 legs, a bad code or date, a leg before the one before it.
 */
export function cleanLegs(raw: unknown, origin: string, today: string): TripLeg[] {
  if (!Array.isArray(raw) || raw.length < MIN_LEGS || raw.length > MAX_LEGS) throw new TravelError("bad-input", `legs must be ${MIN_LEGS} to ${MAX_LEGS} flights ({ from, to, date }).`);
  let previous = today;
  return raw.map((entry, i) => {
    const o = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const code = (v: unknown, what: string) => {
      const c = String(v ?? "").trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) throw new TravelError("bad-input", `leg ${i + 1}: ${what} must be a 3-letter airport code.`);
      return c;
    };
    const from = code(o.from || (i === 0 ? origin : ""), "from");
    const to = code(o.to, "to");
    if (from === to) throw new TravelError("bad-input", `leg ${i + 1}: from and to are the same.`);
    const date = String(o.date ?? o.depart ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new TravelError("bad-input", `leg ${i + 1}: date must be like 2027-03-12.`);
    if (date < previous) throw new TravelError("bad-input", i === 0 ? "leg 1: the date is in the past." : `leg ${i + 1} is before leg ${i}: put the legs in date order.`);
    previous = date;
    return { from, to, date };
  });
}

/** @returns The warnings a set of priced legs calls for. */
export function multiWarnings(legs: readonly PricedLeg[]): MultiWarning[] {
  const out: MultiWarning[] = ["separate-tickets"];
  if (legs.some((l, i) => i > 0 && l.date === legs[i - 1]!.date)) out.push("same-day");
  if (legs.some((l, i) => i > 0 && l.from !== legs[i - 1]!.to)) out.push("surface-gap");
  if (legs.some((l) => l.price === undefined)) out.push("missing-price");
  return out;
}

/**
 * The sites' own multi-city searches. Kayak's path form is well known; Google's text query and Skyscanner's `/d/` path
 * are unverified, so the user should check the legs on the page.
 *
 * @param legs - The legs.
 * @param adults - Passengers.
 * @returns One https link per site.
 */
export function multiCityLinks(legs: readonly TripLeg[], adults: number): MultiCityLink[] {
  const text = `Flights ${legs.map((l) => `from ${l.from} to ${l.to} on ${l.date}`).join(", then ")}${adults > 1 ? `, ${adults} adults` : ""}`;
  return [
    { site: "google", url: `https://www.google.com/travel/flights?q=${encodeURIComponent(text)}&curr=USD&hl=en` },
    { site: "skyscanner", url: `https://www.skyscanner.com/transport/d/${legs.map((l) => `${l.from.toLowerCase()}/${l.date}/${l.to.toLowerCase()}`).join("/")}?adultsv2=${adults}&currency=USD` },
    { site: "kayak", url: `https://www.kayak.com/flights/${legs.map((l) => `${l.from}-${l.to}/${l.date}`).join("/")}/${adults}adults?sort=price_a&currency=USD` },
  ];
}

/**
 * Prices a trip: each leg as a one-way (one after another, so the sources' caches and limits hold), and, when a source
 * can, all the legs as one ticket.
 *
 * @param legs - Checked legs.
 * @param d - `priceLeg`: the rows of one leg, cheapest first; `ticket`: the one-ticket price; `ilsPerUsd`; `signal`.
 * @returns The priced trip.
 */
export async function priceMultiCity(
  legs: readonly TripLeg[],
  d: {
    adults: number;
    priceLeg: (leg: TripLeg) => Promise<{ rows: FlightRow[]; errors: string[] }>;
    ticket?: (legs: readonly TripLeg[]) => Promise<SingleTicket | undefined>;
    ilsPerUsd?: number | undefined;
    signal?: AbortSignal;
    now?: () => number;
  },
): Promise<MultiCityResult> {
  const errors: string[] = [];
  const priced: PricedLeg[] = [];
  const usd = (r: FlightRow): number | undefined => (r.currency === "USD" ? r.price : r.ils !== undefined && d.ilsPerUsd ? Math.round((r.ils / d.ilsPerUsd) * 100) / 100 : undefined);
  for (const leg of legs) {
    if (d.signal?.aborted) throw new TravelError("http", "The search was stopped.");
    try {
      const got = await d.priceLeg(leg);
      errors.push(...got.errors);
      const best = got.rows.map((r) => ({ r, p: usd(r) })).filter((x): x is { r: FlightRow; p: number } => x.p !== undefined).sort((a, b) => a.p - b.p)[0];
      priced.push(best ? { ...leg, price: best.p, ...(best.r.ils !== undefined ? { ils: best.r.ils } : {}), ...(best.r.airline ? { airline: best.r.airline } : {}), source: best.r.source, stops: best.r.out.stops, ...(best.r.url ? { url: best.r.url } : {}) } : { ...leg, error: "No price was found for this leg." });
    } catch (e) {
      priced.push({ ...leg, error: e instanceof TravelError ? e.message : "The search for this leg failed." });
    }
  }
  let ticket: SingleTicket | undefined;
  if (d.ticket) {
    try {
      ticket = await d.ticket(legs);
    } catch (e) {
      errors.push(e instanceof TravelError ? e.message : "The one-ticket price failed.");
    }
  }
  const all = priced.every((l) => l.price !== undefined);
  return {
    multi: true,
    legs: priced,
    adults: d.adults,
    ...(all ? { total: Math.round(priced.reduce((s, l) => s + l.price!, 0) * 100) / 100 } : {}),
    ...(all && priced.every((l) => l.ils !== undefined) ? { totalIls: Math.round(priced.reduce((s, l) => s + l.ils!, 0)) } : {}),
    ...(ticket ? { ticket } : {}),
    warnings: multiWarnings(priced),
    links: multiCityLinks(legs, d.adults),
    errors: [...new Set(errors)],
    fetchedAt: (d.now ?? Date.now)(),
  };
}

const WARNING_TEXT: Record<MultiWarning, string> = {
  "separate-tickets": "the total is of separate one-way tickets: a late or cancelled flight does not protect the next one, and bags are paid and checked in again for each",
  "same-day": "two legs are on the same day: check there is enough time between them",
  "surface-gap": "a leg starts somewhere other than where the one before ended: the user gets there on their own",
  "missing-price": "some legs have no price, so there is no total",
};

/** @returns The summary of a multi-city search the model reads. */
export function multiCityText(r: MultiCityResult): string {
  const lines = [`Multi-city trip, ${r.legs.length} legs, ${r.adults} adult(s):`];
  r.legs.forEach((l, i) => lines.push(`${i + 1}. ${l.from}→${l.to} ${l.date}: ${l.price !== undefined ? `$${Math.round(l.price)}${l.ils !== undefined ? ` (₪${l.ils})` : ""} (${l.source})` : l.error}`));
  if (r.total !== undefined) lines.push(`Total of separate tickets: $${Math.round(r.total)}${r.totalIls !== undefined ? ` (₪${r.totalIls})` : ""}.`);
  if (r.ticket) lines.push(`One ticket for all legs (Duffel): ${Math.round(r.ticket.price)} ${r.ticket.currency}, ${r.ticket.airline}.`);
  lines.push(`Tell the user: ${r.warnings.map((w) => WARNING_TEXT[w]).join("; ")}.`);
  lines.push(`The sites' multi-city searches (check the legs there): ${r.links.map((l) => l.url).join(" ")}`);
  if (r.errors.length) lines.push(`Problems: ${r.errors.join("; ")}`);
  lines.push("You only search: never book or pay.");
  return lines.join("\n");
}
