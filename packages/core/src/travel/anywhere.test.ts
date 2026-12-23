import { test } from "node:test";
import assert from "node:assert/strict";
import { EcbRates, FlightPriceStore, FlightPricesService, cheapestPerCity, travelpayouts } from "./flights.js";
import { anywhereText, cleanAnywhereQuery } from "./tools.js";
import type { HttpFetch } from "./types.js";

const fare = (destination: string, price: number, day = "2027-03-10") => ({ destination, destination_airport: destination === "LON" ? "STN" : destination, origin: "TLV", price, departure_at: `${day}T06:00:00+02:00`, airline: "W6", transfers: 0 });

const fakeHttp = (data: unknown[], calls: string[] = []): HttpFetch => async (url) => {
  calls.push(url);
  return { ok: true, status: 200, json: async () => (url.includes("prices_for_dates") ? { success: true, data } : {}) } as unknown as Awaited<ReturnType<HttpFetch>>;
};

test("anywhere: one row per city, cheapest first; rows without a price or destination dropped", () => {
  const out = cheapestPerCity([fare("LON", 90), fare("ATH", 40), fare("LON", 60, "2027-03-12"), fare("TLV", 5), { price: 3 }, fare("", 3)], "TLV");
  assert.deepEqual(out.map((c) => [c.city, c.airport, c.price, c.date]), [["ATH", "ATH", 40, "2027-03-10"], ["LON", "STN", 60, "2027-03-12"]]);
});

test("anywhere: the request names only the origin with unique=true, and a second look is cached", async () => {
  const calls: string[] = [];
  const http = fakeHttp([fare("ATH", 40)], calls);
  const s = new FlightPricesService(() => travelpayouts({ token: "t", http }), new FlightPriceStore(), new EcbRates(http));
  const r = await s.anywhere({ from: "TLV", month: "2027-03" });
  await s.anywhere({ from: "TLV", month: "2027-03" });
  assert.equal(calls.length, 1);
  const p = new URL(calls[0]!).searchParams;
  assert.deepEqual([p.get("origin"), p.get("destination"), p.get("unique"), p.get("departure_at"), p.get("sorting")], ["TLV", null, "true", "2027-03", "price"]);
  assert.equal(r.anywhere, true);
  assert.match(anywhereText(r), /1\. ATH: \$40 on 2027-03-10, direct/);
});

test("anywhere: an empty answer says what to try; the query is checked", async () => {
  const http = fakeHttp([]);
  const s = new FlightPricesService(() => travelpayouts({ token: "t", http }), new FlightPriceStore(), new EcbRates(http));
  assert.match(anywhereText(await s.anywhere({ from: "TLV" })), /No destinations with a price/);
  assert.deepEqual(cleanAnywhereQuery({}, "TLV"), { from: "TLV", currency2: "ILS" });
  assert.throws(() => cleanAnywhereQuery({ month: "2020-01" }, "TLV", Date.parse("2026-12-23")), /past/);
});
