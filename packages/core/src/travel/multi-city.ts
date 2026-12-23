import { sourceName, type FlightRow, type FlightSiteLink } from "./flight-sites.js";
import { metroOf } from "./metro.js";
import { cleanFlightQuery } from "./service.js";
import { passengersText, TravelError, type FlightQuery } from "./types.js";

type Price = { amount: number; currency: string };
type LegPrice = Price & { airline: string; source: FlightRow["source"] };

/** An itinerary quote from Duffel, for the whole party. */
export type MultiCityOffer = Price & { airline: string };

/**
 * Validates 2–5 one-way legs in date order with shared passenger and cabin settings.
 * @param raw - The tool arguments, including an explicit origin and destination for each leg.
 * @param now - Time in milliseconds, for checking that departures are in the future.
 */
export function cleanMultiCity(raw: Record<string, unknown>, now: number): FlightQuery[] {
  if (!Array.isArray(raw.legs) || raw.legs.length < 2 || raw.legs.length > 5) {
    throw new TravelError("bad-input", "legs must contain 2 to 5 one-way flights.");
  }
  const legs = Array.from(raw.legs, (leg: unknown) => {
    if (!leg || typeof leg !== "object" || Array.isArray(leg)) {
      throw new TravelError("bad-input", "Each leg needs from, to and depart.");
    }
    const { from, to, depart } = leg as Record<string, unknown>;
    const q = cleanFlightQuery({ ...raw, from, to, depart, return: undefined }, "", now);
    if (new Date(`${q.depart}T00:00:00Z`).toISOString().slice(0, 10) !== q.depart) {
      throw new TravelError("bad-input", "Each leg needs a real departure date.");
    }
    return q;
  });
  if (legs.some((q, i) => i > 0 && q.depart < legs[i - 1]!.depart)) {
    throw new TravelError("bad-input", "Leg departure dates must be in order.");
  }
  return legs;
}

/**
 * Builds public multi-city search links for the entire itinerary.
 * @param legs - The checked legs with shared passenger and cabin settings.
 */
export function multiCityLinks(legs: readonly FlightQuery[]): FlightSiteLink[] {
  const q = legs[0]!;
  const place = (c: string) => (q.nearby && metroOf(c)?.name) || c;
  const kay = (c: string) => q.nearby ? `${c},nearby` : c;
  const cabin = q.cabin === "premium_economy" ? "premiumeconomy" : q.cabin;
  const kids = q.childAges ?? [];
  const routes = legs.map((l) => `from ${place(l.from)} to ${place(l.to)} on ${l.depart}`).join(", then ");
  const google = `Multi-city flights ${routes} for ${passengersText(q)} in ${q.cabin.replace("_", " ")}`;
  const skyPath = legs.map((l) => `${l.from.toLowerCase()}/${l.depart}/${l.to.toLowerCase()}`).join("/");
  const kayakPath = legs.map((l) => `${kay(l.from)}-${kay(l.to)}/${l.depart}`).join("/");
  return [
    { site: "google", url: `https://www.google.com/travel/flights?q=${encodeURIComponent(google)}&curr=USD&hl=en` },
    { site: "skyscanner", url: `https://www.skyscanner.com/transport/d/${skyPath}/?adultsv2=${q.adults}${kids.length ? `&childrenv2=${kids.join("|")}` : ""}&cabinclass=${cabin}&currency=USD` },
    { site: "kayak", url: `https://www.kayak.com/flights/${kayakPath}/${q.adults}adults${kids.length ? `/children-${kids.map((a) => a < 2 ? "1L" : String(a)).join("-")}` : ""}${q.cabin === "economy" ? "" : `/${cabin}`}?sort=price_a&currency=USD` },
  ];
}

/**
 * Finds each leg's cheapest indicative price in a common currency when possible, and totals complete itineraries.
 * @param legs - The checked legs.
 * @param rows - The one-way results, in leg order. Provider rows are for the party, other rows are as displayed.
 * @param ilsPerUsd - The existing site rate for USD rows that lack a shekel price.
 */
export function priceMultiCity(legs: readonly FlightQuery[], rows: readonly (readonly FlightRow[])[], ilsPerUsd?: number) {
  const candidates = legs.map((q, i) => {
    const byCurrency = new Map<string, LegPrice>();
    for (const row of rows[i] ?? []) {
      const travellers = row.source === "amadeus" || row.source === "duffel" ? q.adults + (q.childAges?.length ?? 0) : 1;
      const ils = row.ils ?? (row.currency === "USD" && ilsPerUsd ? Math.round(row.price * ilsPerUsd) : 0);
      const prices = [{ amount: row.price, currency: row.currency }, { amount: ils, currency: "ILS" }];
      for (const { amount, currency } of prices) {
        if (!currency || !Number.isFinite(amount) || amount <= 0) continue;
        const price = amount / travellers;
        if (price < (byCurrency.get(currency)?.amount ?? Infinity)) {
          byCurrency.set(currency, { amount: price, currency, airline: row.airline, source: row.source });
        }
      }
    }
    return byCurrency;
  });
  const priced = candidates.filter((c) => c.size);
  const common = ["ILS", "USD", ...(priced[0]?.keys() ?? [])].find((currency) =>
    priced.length > 0 && priced.every((c) => c.has(currency)));
  const prices = candidates.map((c) => common ? c.get(common) : c.get("ILS") ?? c.get("USD") ?? c.values().next().value);
  const total = common && priced.length === legs.length
    ? { amount: Math.round(prices.reduce((sum, price) => sum + (price?.amount ?? 0), 0) * 100) / 100, currency: common }
    : undefined;
  return { prices, total };
}

/**
 * Formats the indicative one-way prices, the separate Duffel quote, and search links.
 * @param legs - The checked legs.
 * @param result - The one-way prices and any complete total.
 * @param duffel - The optional Duffel quotes for all legs on one itinerary.
 */
export function multiCityText(legs: readonly FlightQuery[], result: ReturnType<typeof priceMultiCity>, duffel: readonly MultiCityOffer[]): string {
  const money = (p: Price) => `${p.currency} ${p.amount.toFixed(2)}`;
  const lines = legs.map((leg, i) => {
    const price = result.prices[i];
    return `${leg.from} → ${leg.to} · ${leg.depart}: ${price ? `${money(price)} (${[price.airline, sourceName(price.source)].filter(Boolean).join(", ")})` : "No price found"}`;
  });
  lines.push(result.total ? `Estimated separate-ticket total: ${money(result.total)} per traveller.` : "No complete total in a single currency.");
  lines.push("These are separate tickets. If one flight is delayed, the next ticket may go unused. The estimate averages airline API prices per traveller and uses site and Travelpayouts prices as displayed.");
  for (const offer of duffel) lines.push(`Duffel itinerary for all travellers: ${money(offer)}${offer.airline ? ` (${offer.airline})` : ""}.`);
  lines.push(...multiCityLinks(legs).map(({ site, url }) => `${sourceName(site)}: ${url}`));
  return lines.join("\n");
}
