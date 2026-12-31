import assert from "node:assert/strict";
import test from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { AMADEUS_HOSTS, amadeus } from "./travel/amadeus.js";
import { DUFFEL_URL, duffel } from "./travel/duffel.js";
import type { FlightQuery, StayQuery } from "./travel/types.js";

/** One fake answer: a JSON body, or a string that is not JSON (sent as it is). */
interface Reply {
  status: number;
  body: unknown;
}

/** One call to the provider: the kind, the time it is made at, and its query. */
interface Op {
  op: "flights" | "stays" | "multi";
  at?: number;
  q?: unknown;
  legs?: unknown;
}

interface Spec {
  /** Only for amadeus. */
  host?: "test" | "production";
  ops: Op[];
  responses: Reply[];
}

const TOKEN: Reply = { status: 200, body: { access_token: "tok-1", expires_in: 1799 } };

/** Runs the real adapter against a queue of fake answers; returns each op's result and every request made. */
async function run(kind: "amadeus" | "duffel", spec: Spec): Promise<{ results: unknown[]; requests: unknown[] }> {
  const requests: unknown[] = [];
  const queue = [...spec.responses];
  let clock = 0;
  const http = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    requests.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body ?? null });
    const r = queue.shift();
    if (!r) throw new Error("no answer left");
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => JSON.parse(text) as unknown, text: async () => text };
  };
  const p =
    kind === "amadeus"
      ? amadeus({ key: "test-key", secret: "s3cr&t x", host: spec.host ?? "test", http, now: () => clock })
      : duffel({ token: "duffel_test_token", http });
  const results: unknown[] = [];
  for (const o of spec.ops) {
    clock = o.at ?? clock;
    try {
      if (o.op === "flights") results.push({ ok: await p.searchFlights(o.q as FlightQuery) });
      else if (o.op === "stays") results.push({ ok: await p.searchStays(o.q as StayQuery) });
      else results.push({ ok: (await p.searchMultiCity!(o.legs as { from: string; to: string; date: string }[], o.q as FlightQuery)) ?? null });
    } catch (e) {
      const err = e as { code?: string; message: string };
      results.push({ error: { code: err.code, message: err.message } });
    }
  }
  return { results, requests };
}

const seg = (from: string, dep: string, to: string, arr: string, carrier?: string) => ({ departure: { iataCode: from, at: dep }, arrival: { iataCode: to, at: arr }, ...(carrier ? { carrierCode: carrier } : {}) });
const bags = (...b: unknown[]) => [{ fareDetailsBySegment: b.map((x) => (x === undefined ? {} : { includedCheckedBags: x })) }];

const roundTrip = {
  dictionaries: { carriers: { W6: "WIZZ AIR HUNGARY", TK: "TURKISH AIRLINES", ZY: "אל על ישראל" } },
  data: [
    {
      id: "1",
      validatingAirlineCodes: ["LY"],
      price: { grandTotal: "412.50", currency: "EUR" },
      itineraries: [
        { duration: "PT5H30M", segments: [seg("TLV", "2027-03-12T06:10:00", "ath", "2027-03-12T08:20:00", "LY"), seg("ATH", "2027-03-12T10:00:00", "FCO", "2027-03-12T11:40:00")] },
        { duration: "P1DT2H", segments: [seg("FCO", "2027-03-19T12:00:00", "TLV", "2027-03-19T16:30:00")] },
      ],
      travelerPricings: bags({ quantity: 1 }, { weight: 23 }, { quantity: 1 }),
    },
    { id: "2", price: { total: "99", currency: "HUF" }, itineraries: [{ duration: "PT", segments: [seg("TLV", "2027-03-12T06:10:00", "BUD", "2027-03-12T09:10:00", "W6")] }], travelerPricings: bags({ quantity: 0 }) },
    { id: "3", price: { grandTotal: "0" }, itineraries: [{ segments: [] }] },
    { id: "4", price: { grandTotal: "10" }, itineraries: [] },
    { id: 5, validatingAirlineCodes: ["TK"], price: { grandTotal: null, total: 150.5 }, itineraries: [{ duration: "PT1H30", segments: [seg("TLV", "2027-03-12T06:10:00", "IST", "2027-03-12T08:10:00"), seg("IST", "bad", "ATH", "2027-03-12T12:00:00")] }], travelerPricings: bags(null) },
    { id: "6", validatingAirlineCodes: ["ZY"], price: { grandTotal: 77 }, itineraries: [{ duration: "PT45M", segments: [seg("TLV", "2027-03-12T06:10:00", "LCA", "2027-03-12T07:00:00")] }], travelerPricings: bags({ quantity: 1 }, undefined) },
    { id: "7", validatingAirlineCodes: ["ZZ"], price: { grandTotal: "55.1", currency: "USD" }, itineraries: [{ duration: "P2D", segments: [seg("TLV", "2027-03-12T06:10:00", "ATHENS", "2027-03-12T08:10:00"), seg("ATH", "2027-03-12T07:00:00", "ROM", "2027-03-12T09:00:00")] }, 7] },
    "not an offer",
  ],
};

const asked: FlightQuery = { from: "TLV", to: "FCO", depart: "2027-03-12", return: "2027-03-19", adults: 2, cabin: "economy" };

const stayData = {
  data: [
    { hotel: { hotelId: "HTROM001", name: "Hotel Made Up" }, offers: [{ id: "o1", price: { total: "320.00", currency: "EUR" } }] },
    { hotel: { hotelId: "HTROM002" }, offers: [{ id: "o2", price: { total: "0" } }] },
    { hotel: { name: "No Id" }, offers: [{ id: "o3", price: { total: "88" } }] },
    { hotel: { hotelId: "HTROM004", name: "מלון לדוגמה" }, offers: [{ price: { total: 140.5, currency: "USD" } }] },
    { hotel: { hotelId: "HTROM005" } },
  ],
};
const hotels = { data: [{ hotelId: "HTROM001" }, { hotelId: "" }, {}, { hotelId: "HTROM002" }, { hotelId: 4 }, ...Array.from({ length: 25 }, (_, i) => ({ hotelId: `H${i}` }))] };
const stayQ: StayQuery = { city: "Rome", checkin: "2027-03-12", checkout: "2027-03-15", guests: 2 };

const duffelOffers = (n: number) => ({
  data: {
    offers: Array.from({ length: n }, (_, i) => ({
      id: `off_${i}`,
      total_amount: String(900 - i * 10),
      total_currency: i % 2 ? "ILS" : "USD",
      owner: { iata_code: i % 3 === 0 ? "LY" : "BA", name: i % 3 === 0 ? "EL AL ISRAEL AIRLINES" : "BRITISH AIRWAYS" },
      slices: [
        {
          duration: "PT4H20M",
          segments: [
            { departing_at: "2027-03-12T06:10:00", arriving_at: "2027-03-12T08:00:00", destination: { iata_code: "LCA" }, passengers: [{ baggages: [{ type: "checked", quantity: 1 }] }] },
            { departing_at: "2027-03-12T09:30:00", arriving_at: "2027-03-12T11:00:00", destination: { iata_code: "LHR" }, passengers: [{ baggages: [{ type: "checked", quantity: 1 }, { type: "carry_on", quantity: 1 }] }] },
          ],
        },
        ...(i % 4 === 0 ? [] : [{ duration: "PT4H", segments: [{ departing_at: "2027-03-19T12:00:00", arriving_at: "2027-03-19T16:00:00", destination: { iata_code: "TLV" }, passengers: [{ baggages: [{ type: "carry_on", quantity: 1 }] }] }] }]),
      ],
    })),
  },
});

const duffelMixed = {
  data: {
    offers: [
      { id: "a", total_amount: "300", owner: { iata_code: "6H" }, slices: [{ segments: [{ departing_at: "2027-03-12T06:00:00", arriving_at: "2027-03-12T09:00:00", destination: { iata_code: "ATH" }, passengers: [{}] }] }] },
      { id: "b", total_amount: "300", total_currency: "EUR", owner: { iata_code: "FR", name: "RYANAIR" }, slices: [{ segments: [] }] },
      { id: "c", total_amount: "0", owner: {}, slices: [{}] },
      { id: "d", total_amount: "250", owner: { iata_code: "XX", name: "Odd Air" }, slices: [] },
      { id: "e", total_amount: "100", owner: { iata_code: "LY" }, slices: [{ segments: [{ passengers: [{ baggages: [] }] }] }] },
    ],
  },
};

const specs: Array<{ fn: "amadeus" | "duffel"; name: string; spec: Spec }> = [
  { fn: "amadeus", name: "round trip with every kind of offer", spec: { ops: [{ op: "flights", q: asked }], responses: [TOKEN, { status: 200, body: roundTrip }] } },
  {
    fn: "amadeus",
    name: "children, nearby airports, production host, token kept then renewed",
    spec: {
      host: "production",
      ops: [
        { op: "flights", at: 0, q: { from: "LHR", to: "jfk", depart: "2027-04-01", adults: 1, childAges: [1, 5, 13, 17, 0, 11, 12], cabin: "business", nearby: true } },
        { op: "flights", at: 1000, q: { from: "SHA", to: "CDG", depart: "2027-04-01", adults: 1, cabin: "first", nearby: true } },
        { op: "flights", at: 2_000_000, q: { from: "TLV", to: "XXX", depart: "2027-04-01", adults: 3, cabin: "weird", nearby: true } },
      ],
      responses: [TOKEN, { status: 200, body: { data: [] } }, { status: 200, body: { data: [] } }, { status: 200, body: { access_token: "tok-2", expires_in: "abc" } }, { status: 200, body: { data: "x" } }],
    },
  },
  { fn: "amadeus", name: "token refused", spec: { ops: [{ op: "flights", q: asked }], responses: [{ status: 401, body: {} }] } },
  { fn: "amadeus", name: "token server error", spec: { ops: [{ op: "flights", q: asked }], responses: [{ status: 503, body: "down" }] } },
  { fn: "amadeus", name: "token without a token", spec: { ops: [{ op: "flights", q: asked }], responses: [{ status: 200, body: { expires_in: 100 } }] } },
  {
    fn: "amadeus",
    name: "a short token is fetched again; numeric token text",
    spec: {
      ops: [
        { op: "flights", at: 0, q: asked },
        { op: "flights", at: 0, q: asked },
      ],
      responses: [{ status: 200, body: { access_token: 12345, expires_in: 10 } }, { status: 200, body: { data: [] } }, { status: 200, body: { access_token: "tok-b", expires_in: 3600 } }, { status: 200, body: { data: [] } }],
    },
  },
  {
    fn: "amadeus",
    name: "401 on a search clears the token; error title and long detail",
    spec: {
      ops: [
        { op: "flights", at: 0, q: asked },
        { op: "flights", at: 1, q: asked },
      ],
      responses: [TOKEN, { status: 401, body: { errors: [{ title: "Access token expired", detail: "d".repeat(200) }] } }, TOKEN, { status: 400, body: { errors: [{ detail: "only a detail" }] } }],
    },
  },
  { fn: "amadeus", name: "error body that is not JSON, or has no errors", spec: { ops: [{ op: "flights", q: asked }, { op: "flights", q: asked }], responses: [TOKEN, { status: 500, body: "oops" }, { status: 429, body: { errors: [] } }] } },
  { fn: "amadeus", name: "stays by city name", spec: { ops: [{ op: "stays", q: stayQ }], responses: [TOKEN, { status: 200, body: { data: [{ iataCode: "ROM" }] } }, { status: 200, body: hotels }, { status: 200, body: stayData }] } },
  { fn: "amadeus", name: "stays by lower-case code, same day", spec: { ops: [{ op: "stays", q: { city: " rom ", checkin: "2027-03-12", checkout: "2027-03-12", guests: 1 } }], responses: [TOKEN, { status: 200, body: hotels }, { status: 200, body: stayData }] } },
  { fn: "amadeus", name: "stays by a Hebrew city name and a long one", spec: { ops: [{ op: "stays", q: { city: "רומא~ *", checkin: "2027-03-12", checkout: "2027-03-14", guests: 2 } }, { op: "stays", q: { city: "x".repeat(60), checkin: "2027-02-27", checkout: "2027-03-02", guests: 2 } }], responses: [TOKEN, { status: 200, body: { data: [{ iataCode: "ROM" }] } }, { status: 200, body: { data: [] } }, { status: 200, body: { data: [] } }] } },
  { fn: "amadeus", name: "stays: unknown city", spec: { ops: [{ op: "stays", q: { ...stayQ, city: "Nowhere" } }], responses: [TOKEN, { status: 200, body: { data: [] } }] } },
  { fn: "amadeus", name: "stays: city lookup fails", spec: { ops: [{ op: "stays", q: stayQ }], responses: [TOKEN, { status: 400, body: { errors: [{ title: "INVALID DATA RECEIVED", detail: "keyword" }] } }] } },
  { fn: "duffel", name: "round trip, sorted and with bags", spec: { ops: [{ op: "flights", q: { ...asked, childAges: [3, 0] } }], responses: [{ status: 200, body: duffelOffers(6) }] } },
  { fn: "duffel", name: "one way with nearby airports, mixed offers", spec: { ops: [{ op: "flights", q: { from: "LHR", to: "TLV", depart: "2027-05-01", adults: 1, cabin: "premium_economy", nearby: true } }], responses: [{ status: 200, body: duffelMixed }] } },
  { fn: "duffel", name: "only the twenty cheapest", spec: { ops: [{ op: "flights", q: asked }], responses: [{ status: 200, body: duffelOffers(25) }] } },
  { fn: "duffel", name: "no offers key", spec: { ops: [{ op: "flights", q: asked }], responses: [{ status: 200, body: { data: {} } }] } },
  { fn: "duffel", name: "token refused", spec: { ops: [{ op: "flights", q: asked }], responses: [{ status: 401, body: { errors: [{ title: "Unauthorized" }] } }] } },
  { fn: "duffel", name: "error title and message", spec: { ops: [{ op: "flights", q: asked }, { op: "flights", q: asked }, { op: "flights", q: asked }], responses: [{ status: 422, body: { errors: [{ title: "Validation error", message: "m".repeat(170) }] } }, { status: 500, body: "oops" }, { status: 400, body: { errors: [{ message: "just a message" }] } }] } },
  { fn: "duffel", name: "stays are not supported", spec: { ops: [{ op: "stays", q: stayQ }], responses: [] } },
  {
    fn: "duffel",
    name: "multi-city: the cheapest offer with every leg",
    spec: {
      ops: [
        {
          op: "multi",
          legs: [
            { from: "TLV", to: "ATH", date: "2027-06-01" },
            { from: "ATH", to: "ROM", date: "2027-06-05" },
          ],
          q: { adults: 2, childAges: [7], cabin: "economy" },
        },
      ],
      responses: [
        {
          status: 200,
          body: {
            data: {
              offers: [
                { total_amount: "500", total_currency: "EUR", owner: { iata_code: "A3", name: "AEGEAN AIRLINES" }, slices: [{}, {}] },
                { total_amount: "450", owner: { iata_code: "LY" }, slices: [{}, {}] },
                { total_amount: "300", owner: { iata_code: "BA" }, slices: [{}] },
                { total_amount: "450", total_currency: "EUR", owner: { iata_code: "BA" }, slices: [{}, {}] },
                { total_amount: "0", owner: {}, slices: [{}, {}] },
              ],
            },
          },
        },
      ],
    },
  },
  {
    fn: "duffel",
    name: "multi-city: no offer, then an error",
    spec: {
      ops: [
        { op: "multi", legs: [{ from: "TLV", to: "ATH", date: "2027-06-01" }], q: { adults: 0, cabin: "first" } },
        { op: "multi", legs: [{ from: "TLV", to: "ATH", date: "2027-06-01" }], q: { adults: 1, cabin: "first" } },
      ],
      responses: [{ status: 200, body: { data: { offers: [] } } }, { status: 401, body: {} }],
    },
  },
];

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [{ fn: "constants", name: "hosts and address", in: {}, out: { hosts: AMADEUS_HOSTS, duffel: DUFFEL_URL } }];
  for (const s of specs) cases.push({ fn: s.fn, name: s.name, in: s.spec, out: await run(s.fn, s.spec) });
  return cases;
}

test("travel amadeus and duffel: the golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_amadeus", cases);
  const golden = readGolden("travel_amadeus");
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i])));
});
