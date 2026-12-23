import { airlineName, isIsraeli } from "./carriers.js";
import { arr, isoMinutes, layoversOf, obj, str, TravelError, type FlightOffer, type FlightQuery, type HttpFetch, type Leg, type StayOffer, type TravelProvider } from "./types.js";
import { searchCode } from "./metro.js";
import type { MultiCityOffer } from "./multi-city.js";

/**
 * Duffel (https://duffel.com), search only: the user's own access token (a "test" token gives sample data). KesherAI
 * only creates an offer request and reads the offers; it never creates an order or pays. Duffel Stays needs map
 * coordinates, so stays are not offered through it yet.
 */

/** The API address. */
export const DUFFEL_URL = "https://api.duffel.com";

/**
 * The Duffel adapter.
 *
 * @param o - The token and the fetch to use.
 * @returns A provider; `searchStays` says it is not supported.
 */
export function duffel(o: { token: string; http: HttpFetch }): TravelProvider & {
  searchMultiCity(legs: readonly FlightQuery[], signal?: AbortSignal): Promise<MultiCityOffer[]>;
} {
  /** One slice of an offer as a leg. */
  function leg(slice: unknown): Leg {
    const s = obj(slice);
    const segs = arr(s.segments).map(obj);
    const minutes = isoMinutes(s.duration);
    const layovers = layoversOf(segs.map((g) => ({ lands: str(obj(g.destination).iata_code), arriveAt: str(g.arriving_at), departAt: str(g.departing_at) })));
    return { departAt: str(segs[0]?.departing_at), arriveAt: str(segs[segs.length - 1]?.arriving_at), stops: Math.max(0, segs.length - 1), ...(minutes !== undefined ? { minutes } : {}), ...(layovers.length ? { layovers } : {}) };
  }

  /**
   * Whether every passenger has a checked bag on every segment (`segments[].passengers[].baggages`, type "checked").
   * @returns undefined when the offer does not list the baggages.
   */
  function checkedBags(slices: unknown[]): boolean | undefined {
    const pax = slices.flatMap((sl) => arr(obj(sl).segments)).flatMap((g) => arr(obj(g).passengers)).map(obj);
    if (!pax.length || pax.some((p) => !Array.isArray(p.baggages))) return undefined;
    return pax.every((p) => arr(p.baggages).some((b) => str(obj(b).type) === "checked" && Number(obj(b).quantity ?? 0) > 0));
  }

  function slice(q: FlightQuery) {
    return { origin: searchCode(q.from, q.nearby), destination: searchCode(q.to, q.nearby), departure_date: q.depart };
  }

  async function requestOffers(q: FlightQuery, slices: ReturnType<typeof slice>[], signal?: AbortSignal): Promise<unknown[]> {
    const body = JSON.stringify({ data: { slices, passengers: [...Array.from({ length: q.adults }, () => ({ type: "adult" })), ...(q.childAges ?? []).map((age) => ({ age }))], cabin_class: q.cabin } });
    const res = await o.http(`${DUFFEL_URL}/air/offer_requests?return_offers=true&supplier_timeout=15000`, {
      method: "POST",
      headers: { Authorization: `Bearer ${o.token}`, "Duffel-Version": "v2", "Content-Type": "application/json", Accept: "application/json" },
      body,
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const err = obj(arr(obj(await res.json().catch(() => ({}))).errors)[0]);
      throw new TravelError("http", res.status === 401 ? "Duffel refused the token (check it in Settings › Travel)." : `Duffel: ${str(err.title) || `HTTP ${res.status}`}${str(err.message) ? ` (${str(err.message).slice(0, 160)})` : ""}.`);
    }
    return arr(obj(obj(await res.json()).data).offers);
  }

  return {
    id: "duffel",
    label: "Duffel",
    async searchFlights(q: FlightQuery, signal?: AbortSignal): Promise<FlightOffer[]> {
      const slices = [slice(q)];
      if (q.return) slices.push(slice({ ...q, from: q.to, to: q.from, depart: q.return }));
      const offers = await requestOffers(q, slices, signal);
      const out: FlightOffer[] = [];
      for (const raw of offers) {
        const d = obj(raw);
        const slicesOut = arr(d.slices);
        const price = Number(d.total_amount);
        if (!slicesOut.length || !(price > 0)) continue;
        const owner = obj(d.owner);
        const code = str(owner.iata_code);
        const bags = checkedBags(slicesOut);
        out.push({
          provider: "duffel",
          id: str(d.id),
          airline: code,
          airlineName: airlineName(code, str(owner.name) || undefined),
          israeli: isIsraeli(code),
          price,
          currency: str(d.total_currency) || "USD",
          out: leg(slicesOut[0]),
          ...(slicesOut[1] ? { back: leg(slicesOut[1]) } : {}),
          ...(bags !== undefined ? { checkedBags: bags } : {}),
        });
      }
      return out.sort((a, b) => a.price - b.price).slice(0, 20);
    },
    async searchMultiCity(legs, signal) {
      const offers = await requestOffers(legs[0]!, legs.map(slice), signal);
      const cheapest = new Map<string, MultiCityOffer>();
      for (const raw of offers) {
        const offer = obj(raw);
        const amount = Number(offer.total_amount);
        const currency = str(offer.total_currency);
        if (arr(offer.slices).length !== legs.length || !currency || !Number.isFinite(amount) || amount <= 0) continue;
        if (amount >= (cheapest.get(currency)?.amount ?? Infinity)) continue;
        const owner = obj(offer.owner);
        cheapest.set(currency, { amount, currency, airline: airlineName(str(owner.iata_code), str(owner.name) || undefined) });
      }
      return [...cheapest.values()];
    },
    async searchStays(): Promise<StayOffer[]> {
      throw new TravelError("unsupported", "Duffel stays are not supported yet (it needs map coordinates); use Amadeus for hotels.");
    },
  };
}
