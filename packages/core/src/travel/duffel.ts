import { airlineName, isIsraeli } from "./carriers.js";
import { arr, isoMinutes, layoversOf, obj, str, TravelError, type FlightOffer, type FlightQuery, type HttpFetch, type Leg, type StayOffer, type TravelProvider } from "./types.js";
import { searchCode } from "./metro.js";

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
export function duffel(o: { token: string; http: HttpFetch }): TravelProvider {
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

  /** Creates one offer request and gives its offers. */
  async function offerRequest(slices: Array<{ origin: string; destination: string; departure_date: string }>, q: Pick<FlightQuery, "adults" | "childAges" | "cabin">, signal?: AbortSignal): Promise<unknown[]> {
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
      const from = searchCode(q.from, q.nearby);
      const to = searchCode(q.to, q.nearby);
      const slices = [{ origin: from, destination: to, departure_date: q.depart }, ...(q.return ? [{ origin: to, destination: from, departure_date: q.return }] : [])];
      const offers = await offerRequest(slices, q, signal);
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
    async searchMultiCity(legs, q, signal) {
      // One offer request with every leg as a slice (Duffel's multi-city). Not checked with a real token.
      const data = await offerRequest(legs.map((l) => ({ origin: l.from, destination: l.to, departure_date: l.date })), q, signal);
      let best: { price: number; currency: string; airline: string } | undefined;
      for (const raw of data) {
        const d = obj(raw);
        const price = Number(d.total_amount);
        if (arr(d.slices).length !== legs.length || !(price > 0) || (best && best.price <= price)) continue;
        const owner = obj(d.owner);
        best = { price, currency: str(d.total_currency) || "USD", airline: airlineName(str(owner.iata_code), str(owner.name) || undefined) };
      }
      return best;
    },
    async searchStays(): Promise<StayOffer[]> {
      throw new TravelError("unsupported", "Duffel stays are not supported yet (it needs map coordinates); use Amadeus for hotels.");
    },
  };
}
