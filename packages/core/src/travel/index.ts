import { join } from "node:path";
import { FlightSiteSearch } from "./flight-sites.js";
import { EcbRates, FlightPriceStore, FlightPricesService, travelpayouts } from "./flights.js";
import { IlsRates } from "./ils.js";
import type { PrivateReader } from "./site-read.js";
import { StaySearchService } from "./stays.js";
import { TourSearchService } from "./tours.js";
import { NO_KEY_TEXT, NO_PRICE_YET, TravelService, type TravelSettings } from "./service.js";
import { TravelWatches, type Watch } from "./watches.js";
import { seatedTravellers, type FlightQuery, type HttpFetch, type StayQuery } from "./types.js";
import { TripWeather } from "./weather.js";
import { SavedTravel } from "./saved.js";

export { travelTools, TRAVEL_NOTE } from "./tools.js";
export { TravelService, type TravelSettings } from "./service.js";
export { TravelWatches, type Watch } from "./watches.js";
export { FlightPricesService, type FlightPricesResult } from "./flights.js";
export { FlightSiteSearch, type FlightRowsResult } from "./flight-sites.js";
export { StaySearchService, type StaysResult } from "./stays.js";
export { TourSearchService, type ToursResult } from "./tours.js";
export { tripFromLink, tripFromLinkText, type TripFromLinkResult, type TripPlace } from "./trip-from-link.js";
export { socialVideoReader, type SocialVideoReader } from "./social-video.js";
export type { PageRead, PrivateReader } from "./site-read.js";
import { Geocoder } from "./geocode.js";
export { Geocoder } from "./geocode.js";
import { SavedPlaces } from "./places.js";
export { SavedPlaces, type SavedPlace } from "./places.js";
export { TripWeather } from "./weather.js";
export { SavedTravel, type SavedItem } from "./saved.js";

/** The real `fetch`, narrowed to what the adapters use. */
export const realFetch: HttpFetch = (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) });

/**
 * Puts the travel parts together: the search service (with the shekel rates cached in `travel-rates.json`) and the
 * price watches (in `travel-watches.json`), whose price lookup is the cheapest offer of the watch's own search, and the
 * month price calendar (Travelpayouts with the user's token; cached in `travel-flight-prices.json`, the ECB rates for
 * the second currency in `travel-ecb-rates.json`).
 *
 * @param dir - KesherAI's data folder.
 * @param settings - The current settings (read each time).
 * @param notify - Sends a phone notification (title, body).
 * @param http - `fetch` (a fake in tests).
 * @param browser - The private browser the stay and tour searches read one results page with, and where it logs what it read (none: links only).
 * @returns The service, the watches, the month prices, the stay and tour searches, the trip weather (Open-Meteo) and
 *   the saved options (`travel-saved.json`).
 */
export function buildTravel(
  dir: string,
  settings: () => TravelSettings,
  notify: (title: string, body: string) => Promise<void>,
  http: HttpFetch = realFetch,
  browser: { reader: () => PrivateReader | undefined; log?: (host: string, ok: boolean, note: string) => void } = { reader: () => undefined },
): { service: TravelService; watches: TravelWatches; flights: FlightPricesService; flightSites: FlightSiteSearch; stays: StaySearchService; tours: TourSearchService; weather: TripWeather; saved: SavedTravel; geocoder: Geocoder; places: SavedPlaces } {
  const service = new TravelService(settings, http, new IlsRates(http, join(dir, "travel-rates.json")));
  const watches = new TravelWatches(join(dir, "travel-watches.json"), {
    notify,
    rule: () => {
      const s = settings();
      return { percent: s.dropPercent, shekel: s.dropShekel, everyHours: s.everyHours };
    },
    price: (w: Watch) => cheapest(service, w, flights, ecb),
  });
  const ecb = new EcbRates(http, join(dir, "travel-ecb-rates.json"));
  const flights = new FlightPricesService(
    () => {
      const token = settings().travelpayoutsToken;
      return token ? travelpayouts({ token, http }) : undefined;
    },
    new FlightPriceStore(join(dir, "travel-flight-prices.json")),
    ecb,
  );
  const flightSites = new FlightSiteSearch({ reader: browser.reader, rates: ecb, log: browser.log });
  const stays = new StaySearchService({ reader: browser.reader, rates: ecb, log: browser.log });
  const tours = new TourSearchService({ reader: browser.reader, rates: ecb, log: browser.log });
  return { places: new SavedPlaces(join(dir, "travel-places.json")), geocoder: new Geocoder(join(dir, "travel-geocode.json"), http), service, watches, flights, flightSites, stays, tours, weather: new TripWeather(http), saved: new SavedTravel(join(dir, "travel-saved.json"), Date.now, (amount, currency) => toIls(ecb, amount, currency)) };
}

/** @returns `amount` of `currency` in shekels at the ECB rate, or undefined when a rate is unknown. */
async function toIls(ecb: EcbRates, amount: number, currency: string): Promise<number | undefined> {
  const ils = await ecb.usdTo("ILS");
  const from = currency === "USD" ? { rate: 1 } : await ecb.usdTo(currency);
  return ils && from && from.rate > 0 ? (amount * ils.rate) / from.rate : undefined;
}

/**
 * The cheapest offer of a watch's search, in shekels, or why there is none. A flight with no airline key (or no offer)
 * falls back to Travelpayouts' price for those days when its key is set, at the ECB rate.
 */
async function cheapest(service: TravelService, w: Watch, flights?: FlightPricesService, ecb?: EcbRates): Promise<{ ils: number; who: string } | { error: string }> {
  const r = w.kind === "flight" ? await service.searchFlights(w.query as FlightQuery) : await service.searchStays(w.query as StayQuery);
  const best = r.noKey ? undefined : r.offers.find((o) => o.ils !== undefined);
  if (!best && w.kind === "flight" && flights?.hasKey()) {
    const q = w.query as FlightQuery;
    const fare = (await flights.exact({ from: q.from, to: q.to, depart: q.depart, ...(q.return ? { return: q.return } : {}) }).catch(() => []))[0];
    const rate = fare ? await ecb?.usdTo("ILS").catch(() => undefined) : undefined;
    if (fare && rate) return { ils: Math.round(fare.price * rate.rate * seatedTravellers(q)), who: `${fare.airline} (Travelpayouts)` };
  }
  // With only Travelpayouts' key, a day nobody searched lately is not a missing key: the watch keeps looking.
  if (r.noKey) return { error: w.kind === "flight" && flights?.hasKey() ? NO_PRICE_YET : NO_KEY_TEXT };
  if (!best) return { error: r.errors[0] ?? "No price found." };
  const who = "airlineName" in best ? `${best.airlineName} ${best.airline}` : best.name;
  return { ils: best.ils!, who };
}
