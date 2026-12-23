import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLegs, multiCityLinks, multiCityText, priceMultiCity } from "./multi-city.js";
import { duffel } from "./duffel.js";
import { travelTools } from "./tools.js";
import type { FlightRow } from "./flight-sites.js";
import type { HttpFetch } from "./types.js";

const legs = [{ from: "TLV", to: "ATH", date: "2027-03-10" }, { from: "ATH", to: "ROM", date: "2027-03-14" }, { from: "ROM", to: "TLV", date: "2027-03-18" }];
const row = (price: number, over: Partial<FlightRow> = {}): FlightRow => ({ id: `r${price}`, source: "travelpayouts", airline: "W6", out: { stops: 0 }, price, currency: "USD", ils: price * 4, ...over });

test("multi-city: 2-5 legs, in date order, none in the past", () => {
  assert.deepEqual(cleanLegs([{ to: "ath", date: "2027-03-10" }, { from: "ATH", to: "ROM", depart: "2027-03-14" }], "TLV", "2026-12-23"), legs.slice(0, 2));
  assert.throws(() => cleanLegs([legs[0]], "TLV", "2026-12-23"), /2 to 5/);
  assert.throws(() => cleanLegs([...legs, ...legs], "TLV", "2026-12-23"), /2 to 5/);
  assert.throws(() => cleanLegs([legs[1], legs[0]], "TLV", "2026-12-23"), /date order/);
  assert.throws(() => cleanLegs(legs, "TLV", "2028-01-01"), /past/);
});

test("multi-city: the total is the cheapest of every leg, with the separate-tickets warning", async () => {
  const r = await priceMultiCity(legs, { adults: 1, ilsPerUsd: 4, priceLeg: async (l) => ({ rows: [row(90), row(l.to === "ROM" ? 50 : 70)], errors: [] }), ticket: async () => ({ price: 300, currency: "USD", airline: "LY" }) });
  assert.equal(r.total, 190);
  assert.equal(r.totalIls, 760);
  assert.equal(r.ticket?.price, 300);
  assert.deepEqual(r.warnings, ["separate-tickets"]);
  assert.match(multiCityText(r), /Total of separate tickets: \$190/);
});

test("multi-city: a leg with no price (or a failed one) leaves no total", async () => {
  const r = await priceMultiCity(legs, { adults: 2, priceLeg: async (l) => { if (l.to === "ROM") return { rows: [], errors: [] }; if (l.to === "TLV") throw new Error("boom"); return { rows: [row(70)], errors: [] }; } });
  assert.equal(r.total, undefined);
  assert.deepEqual(r.legs.map((l) => l.price), [70, undefined, undefined]);
  assert.ok(r.warnings.includes("missing-price"));
  assert.equal(r.legs[2]!.error, "The search for this leg failed.");
});

test("multi-city: links to the three sites; Duffel sends every leg as a slice", async () => {
  assert.match(multiCityLinks(legs, 2)[2]!.url, /kayak\.com\/flights\/TLV-ATH\/2027-03-10\/ATH-ROM\/2027-03-14\/ROM-TLV\/2027-03-18\/2adults/);
  let body: { data: { slices: unknown[] } } | undefined;
  const http: HttpFetch = async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return { ok: true, status: 200, json: async () => ({ data: { offers: [{ total_amount: "450", total_currency: "USD", owner: { iata_code: "LY" }, slices: [{}, {}, {}] }, { total_amount: "10", slices: [{}] }] } }) } as unknown as Awaited<ReturnType<HttpFetch>>;
  };
  const t = await duffel({ token: "t", http }).searchMultiCity!(legs, { adults: 1, cabin: "economy" });
  assert.equal(body!.data.slices.length, 3);
  assert.equal(t?.price, 450);
});

test("travel_search_flights with `legs` gives a flight-multi surface", async () => {
  const service = { settings: () => ({ origin: "TLV" }), providers: () => [] };
  const tool = travelTools({ service, watches: {} } as unknown as Parameters<typeof travelTools>[0]).find((t) => t.spec.name === "travel_search_flights")!;
  const out = await tool.run({ legs: [{ to: "ATH", date: "2099-03-10" }, { from: "ATH", to: "TLV", date: "2099-03-14" }] }, { signal: new AbortController().signal, recordChange: () => undefined });
  assert.equal(out.surface?.kind, "flight-multi");
  assert.match(out.output, /no total|No price/);
});
