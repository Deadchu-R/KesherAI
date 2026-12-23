import assert from "node:assert/strict";
import { test } from "node:test";
import type { FlightRow } from "./flight-sites.js";
import { cleanMultiCity, multiCityLinks, multiCityText, priceMultiCity } from "./multi-city.js";
import { TravelService } from "./service.js";
import { travelTools } from "./tools.js";
import type { HttpFetch } from "./types.js";

const NOW = Date.UTC(2027, 0, 1);
const LEGS = [
  { from: "TLV", to: "FCO", depart: "2027-03-12" },
  { from: "CIA", to: "CDG", depart: "2027-03-15" },
  { from: "CDG", to: "TLV", depart: "2027-03-19" },
];

function row(price: number, source: FlightRow["source"] = "kayak", currency = "USD"): FlightRow {
  return { id: String(price), source, price, currency, airline: "", out: { stops: 0 } };
}

test("multi-city prices use the cheapest comparable quote for each leg and total the itinerary", () => {
  const legs = cleanMultiCity({ legs: LEGS, adults: 2 }, NOW);
  const result = priceMultiCity(legs, [[row(120), row(200, "duffel")], [row(64.50)], [row(80)]]);
  assert.deepEqual(result.prices.map((p) => p?.amount), [100, 64.50, 80]);
  assert.deepEqual(result.total, { amount: 244.50, currency: "USD" });
  const output = multiCityText(legs, result, []);
  assert.match(output, /USD 244\.50 per traveller/);
  assert.match(output, /These are separate tickets/);
});

test("multi-city keeps known leg prices and omits the total when a leg has no price or currencies differ", () => {
  const legs = cleanMultiCity({ legs: LEGS.slice(0, 2) }, NOW);
  const missing = priceMultiCity(legs, [[row(120)], []]);
  assert.equal(missing.prices[0]?.amount, 120);
  assert.equal(missing.prices[1], undefined);
  assert.equal(missing.total, undefined);
  assert.match(multiCityText(legs, missing, []), /CIA → CDG · 2027-03-15: No price found/);
  assert.equal(priceMultiCity(legs, [[row(120)], [row(90, "amadeus", "EUR")]]).total, undefined);
});

test("multi-city rejects backwards or invalid dates and requires 2–5 legs", () => {
  assert.throws(() => cleanMultiCity({ legs: [...LEGS].reverse() }, NOW), /dates must be in order/);
  assert.throws(() => cleanMultiCity({ legs: [LEGS[0], { ...LEGS[1], depart: "2027-04-31" }] }, NOW), /real departure date/);
  assert.throws(() => cleanMultiCity({ legs: LEGS.slice(0, 1) }, NOW), /2 to 5/);
  assert.throws(() => cleanMultiCity({ legs: [...LEGS, ...LEGS] }, NOW), /2 to 5/);
  assert.equal(cleanMultiCity({ legs: [LEGS[0], { ...LEGS[1], depart: LEGS[0]!.depart }] }, NOW).length, 2);
});

test("multi-city links carry all legs in order", () => {
  const [google, skyscanner, kayak] = multiCityLinks(cleanMultiCity({ legs: LEGS }, NOW));
  assert.match(new URL(google!.url).searchParams.get("q")!, /TLV to FCO on 2027-03-12.*CIA to CDG on 2027-03-15.*CDG to TLV on 2027-03-19/);
  assert.equal(new URL(skyscanner!.url).pathname, "/transport/d/tlv/2027-03-12/fco/cia/2027-03-15/cdg/cdg/2027-03-19/tlv/");
  assert.match(new URL(kayak!.url).pathname, /TLV-FCO\/2027-03-12\/CIA-CDG\/2027-03-15\/CDG-TLV\/2027-03-19/);
});

test("the flights tool prices one-way legs and sends a single Duffel request for the complete itinerary", async () => {
  const depart = new Date(Date.now() + 86_400_000 * 30).toISOString().slice(0, 10);
  const legs = LEGS.map((leg) => ({ ...leg, depart }));
  const slices = legs.map((leg) => ({ origin: leg.from, destination: leg.to, departure_date: leg.depart }));
  const requests: Array<{ slices: unknown[]; passengers: unknown[]; cabin_class: string }> = [];
  const http: HttpFetch = async (url, init) => {
    assert.match(url, /\/air\/offer_requests\?/);
    const { data } = JSON.parse(init!.body!) as { data: (typeof requests)[number] };
    requests.push(data);
    const quotes = data.slices.length === 1 ? [120] : [400, 350];
    return new Response(JSON.stringify({ data: { offers: quotes.map((price) => ({
      total_amount: String(price), total_currency: "USD", slices: data.slices.map(() => ({})),
    })) } }));
  };
  const service = new TravelService(() => ({
    origin: "TLV", duffelToken: "fake", amadeusHost: "test", everyHours: 24, dropPercent: 8, dropShekel: 150,
  }), http, {
    toIls: async () => undefined,
  } as unknown as TravelService["rates"]);
  const tool = travelTools({ service, watches: {} as Parameters<typeof travelTools>[0]["watches"] })
    .find((t) => t.spec.name === "travel_search_flights")!;
  const result = await tool.run({ legs, adults: 2, cabin: "business" }, { signal: new AbortController().signal } as never);
  assert.deepEqual(requests.map((r) => r.slices), [...slices.map((s) => [s]), slices]);
  assert.deepEqual(requests[3]!.passengers, [{ type: "adult" }, { type: "adult" }]);
  assert.equal(requests[3]!.cabin_class, "business");
  assert.match(result.output, /separate-ticket total: USD 180\.00 per traveller/);
  assert.match(result.output, /Duffel itinerary for all travellers: USD 350\.00/);
});
