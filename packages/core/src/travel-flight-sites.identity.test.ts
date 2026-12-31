import assert from "node:assert/strict";
import test from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  durationIn, extractFlightRows, FLIGHT_SITES, flightRowsText, flightSiteLinks,
  FlightSiteSearch, mergeFlightRows, rowFromOffer, sourceName, stopsIn,
  type FlightRow, type FlightRowsResult, type FlightSite, type FlightSiteDeps,
} from "./travel/flight-sites.js";

const one = { from: "TLV", to: "FCO", depart: "2027-03-10", adults: 1, cabin: "economy" } as const;
const round = { ...one, return: "2027-03-17", adults: 2 };
const nearby = { ...round, from: "JFK", to: "LHR", nearby: true, cabin: "premium_economy", childAges: [8, 1] } as const;
const sample = [
  "Best departing flights", "06:10 – 09:05", "Example Air", "3 hr 55 min", "TLV–FCO",
  "Nonstop", "$168", "07:40 – 12:50", "אוויר לדוגמה", "5 hr 10 min", "1 stop", "$215",
  "Sponsored", "10:00 – 13:00", "No price here",
].join("\n");
const paired = [
  "06:10 – 09:05", "Example Air", "3 hr 55 min", "Nonstop",
  "17:30 – 20:25", "Example Air", "3 hr 55 min", "Nonstop", "$341",
  "6:10 A.M. − 9:05 P.M.+1", "אוויר לדוגמה", "10 hr", "2 stops",
  "12:00 AM — 12:30 PM", "$489",
].join("\n");
const page = (url: string, text: string) => ({ url, text, title: "Synthetic results", elements: [] });
const row = (over: Partial<FlightRow>): FlightRow => ({
  id: "x", source: "google", airline: "Example Air",
  out: { depart: "06:10", arrive: "09:05", stops: 0 }, price: 100, currency: "USD", ...over,
});

test("flight sites match the Rust fixture in JSON key order", async () => {
  const cases: unknown[] = [];
  const add = (op: string, input: unknown, expected: unknown) => cases.push({ op, input, expected: expected ?? null });
  add("sites", null, FLIGHT_SITES);
  for (const query of [one, round, { ...nearby, childAges: [...nearby.childAges] }, { ...one, from: "אבג", nearby: true, childAges: [2] }]) {
    add("links", query, flightSiteLinks(query));
  }
  for (const line of ["3 hr 55 min", "5h 10m", "10 hr", "no time", "  105 MIN  ", "2 hours 5 minutes", "1h55m", "ש2hש", "١h", "", "Nonstop", "2 stops", "Example Air", "10 stops", "1stop", "non-stop", "Indirect", "טDirectט", "1 stop Direct", "3\u00a0hrs 7m"]) {
    add("parsers", line, [durationIn(line) ?? null, stopsIn(line) ?? null]);
  }

  const many = Array.from({ length: 14 }, (_, i) => `${i}:01 - 17:22\nExample Air\n$22`).join("\n");
  for (const [site, text, query] of [
    ["google", sample, one], ["kayak", paired, round], ["skyscanner", "", one],
    ["skyscanner", "\uFEFF12:01 pm – 1:02 PM  Example\r\n\n3h\t10m\r\n$19 $30\n12:01 pm – 1:02 PM  Example\n$30", one],
    ["kayak", many, one],
    ["google", ["05:10 - 07:17", "Best", "€1.234,56", "09:10 - 11:17", "₪ 325", "11:10 - 13:17", "44 GBP", "14:12 - 17:17", "USD 80", "15:12 - 17:17", "$1,200.50"].join("\n"), one],
  ] as const) {
    const url = flightSiteLinks(query).find(link => link.site === site)!.url;
    add("extract", { site, text, query, url }, extractFlightRows(site, page(url, text), query, url));
  }

  type Offer = Parameters<typeof rowFromOffer>[0];
  const offer = {
    id: "demo", provider: "duffel", airlineName: "אוויר לדוגמה", airline: "ZZ", israeli: true,
    out: { departAt: "2027-03-10T07:30:00+02:00", arriveAt: "2027-03-10T09:10:00", stops: 1, minutes: 100,
      layovers: [{ airport: "ZZZ", minutes: 30 }] },
    back: { departAt: "day", arriveAt: "", stops: 0, layovers: [] },
    price: 200, currency: "EUR", ils: 0, checkedBags: false,
  };
  for (const input of [offer, { ...offer, provider: "amadeus", israeli: false, back: undefined, ils: undefined, checkedBags: undefined }]) {
    add("offer", input, rowFromOffer(input as unknown as Offer));
  }

  const groups = [
    [row({ id: "api", source: "amadeus", airline: "אוויר לדוגמה", price: 300, currency: "EUR", ils: 1170 })],
    [row({ id: "site", price: 168 }), row({ id: "duplicate", source: "kayak", airline: "EXAMPLE AIR", price: 150 }),
      row({ id: "later", out: { depart: "08:00", stops: 0 }, price: 400 })],
    [row({ id: "day1", source: "travelpayouts", out: { stops: 0 }, price: 120 }),
      row({ id: "day2", source: "travelpayouts", out: { stops: 0 }, price: 130 })],
  ];
  for (const [rows, rate] of [[groups, 3.6], [groups, undefined], [[], 0], [[[row({ ils: 0 }), row({ id: "tie", ils: 0 })]], 0]] as const) {
    add("merge", { groups: rows, rate }, mergeFlightRows(rows, rate));
  }
  const sources = ["amadeus", "duffel", "travelpayouts", ...FLIGHT_SITES] as const;
  for (const source of sources) add("source", source, sourceName(source));
  for (const readNote of ["blocked", "no-browser", "stopped", "error", "empty", ""]) {
    const result: FlightRowsResult = {
      query: readNote ? round : { ...nearby, childAges: [8, 1] },
      rows: readNote === "no-browser" ? [] : [
        row({ airline: "אוויר לדוגמה", source: "kayak", israeli: true, price: 168.5, ils: 605, back: { depart: "17:30", stops: 1, minutes: 75 } }),
        row({ airline: "", currency: "EUR", out: { stops: 2, minutes: 8 } }),
      ],
      links: [], used: readNote === "no-browser" ? [] : ["kayak", "travelpayouts"], readNote,
      errors: readNote === "blocked" ? ["מקור לדוגמה", "Lookup failed"] : [], fetchedAt: 0,
    };
    const max = readNote === "blocked" ? 1 : readNote === "error" ? -1 : undefined;
    add("text", { result, max }, flightRowsText(result, max));
  }

  const scripts = [
    { available: true, times: [0, 1, 599_999, 600_000, 660_000], sites: FLIGHT_SITES,
      pages: {
        "www.google.com": page("https://sub.google.com/results", sample),
        "www.skyscanner.com": page("https://other.example/results", sample),
        "www.kayak.com": page("https://www.kayak.com/flights", "06:10 – 09:05\nExample Air\n€90"),
      } },
    { available: false, times: [0], sites: FLIGHT_SITES, pages: {} },
    { available: true, times: [0], sites: ["kayak"] as const, pages: {}, stopped: true },
    { available: true, times: [0], sites: ["kayak"] as const, pages: {} },
    { available: true, times: [0, 500], sites: ["skyscanner"] as const,
      pages: { "www.skyscanner.com": page("https://skyscanner.net/", "") } },
    { available: true, times: [0], sites: ["kayak"] as const, pages: { "www.kayak.com": { error: "א".repeat(81) } } },
    { available: true, times: [0], sites: ["kayak"] as const,
      pages: { "www.kayak.com": page("https://kayak.com/", "06:10 – 09:05\nExample Air\n£90") } },
  ];
  for (const script of scripts) {
    const asked: string[] = [];
    const logs: [string, boolean, string][] = [];
    let now = 0;
    const service = new FlightSiteSearch({
      reader: () => script.available ? async url => {
        const host = new URL(url).hostname;
        asked.push(host);
        const p = (script.pages as Record<string, ReturnType<typeof page> | { error: string } | undefined>)[host];
        if (p && "error" in p) throw new Error(p.error);
        return p;
      } : undefined,
      rates: { usdTo: async (currency: string) => {
        if (currency === "ILS") return { rate: 3.65 };
        if (currency === "EUR") return { rate: 1 / 1.08 };
        throw new Error("Unavailable rate");
      } } as FlightSiteDeps["rates"],
      log: (host, ok, note) => logs.push([host, ok, note]),
      now: () => now,
    });
    const signal = "stopped" in script && script.stopped ? AbortSignal.abort() : undefined;
    const results = [];
    for (now of script.times) results.push(await service.search(one, script.sites as readonly FlightSite[], signal));
    add("search", { query: one, ...script }, { canRead: service.canRead(), ilsPerUsd: await service.ilsPerUsd(), results, asked, logs });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_flight_sites", cases);
  assert.deepEqual(readGolden("travel_flight_sites").map(value => JSON.stringify(value)), cases.map(value => JSON.stringify(value)));
});
