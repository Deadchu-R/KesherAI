import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractFlightRows, durationIn, FlightSiteSearch, flightRowsText, flightSiteLinks, mergeFlightRows, stopsIn, type FlightRow, type FlightRowsResult } from "./flight-sites.js";
import { EcbRates, FlightPriceStore, FlightPricesService, type Fare, type FlightPrices, type MonthQuery } from "./flights.js";
import { buildTravel } from "./index.js";
import type { PageRead, PrivateReader } from "./site-read.js";
import { FLIGHTS_NO_SOURCE, cleanFlightPricesQuery, cleanFlightSources, travelTools } from "./tools.js";
import type { FlightQuery, HttpFetch, HttpInit } from "./types.js";
import type { TravelSettings } from "./service.js";

const ECB_XML = "<gesmes:Envelope><Cube><Cube time='2026-11-27'><Cube currency='USD' rate='1.0800'/><Cube currency='ILS' rate='3.9420'/><Cube currency='EUR' rate='1.0'/></Cube></Cube></gesmes:Envelope>";
const NOW = Date.parse("2026-11-29T10:00:00Z");
const Q: FlightQuery = { from: "TLV", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 2, cabin: "economy" };
const ONE_WAY: FlightQuery = { from: "TLV", to: "FCO", depart: "2027-03-10", adults: 1, cabin: "economy" };

/** A small synthetic results page (not a real site's): times, airline, duration, stops and one price per card. */
const page = (url: string, text: string): PageRead => ({ url, title: "results", text, elements: [] });
const ONE_WAY_TEXT = ["Best departing flights", "06:10 – 09:05", "Wizz Air", "3 hr 55 min", "TLV–FCO", "Nonstop", "$168", "07:40 – 12:50", "Israir", "5 hr 10 min", "1 stop", "$215", "Sponsored", "10:00 – 13:00", "No price here"].join("\n");
const RETURN_TEXT = ["06:10 – 09:05", "Wizz Air", "3 hr 55 min", "Nonstop", "17:30 – 20:25", "Wizz Air", "3 hr 55 min", "Nonstop", "$341", "6:10 AM – 9:05 PM+1", "El Al", "10 hr", "2 stops", "7:00 PM – 9:00 PM", "El Al", "$489"].join("\n");

test("links: each site's public search page carries the airports, the dates and the passengers", () => {
  const [g, s, k] = flightSiteLinks(Q);
  assert.equal(g!.site, "google");
  const gu = new URL(g!.url);
  assert.equal(gu.hostname, "www.google.com");
  assert.match(gu.searchParams.get("q")!, /TLV to FCO on 2027-03-10 through 2027-03-17 for 2 adults/);
  assert.equal(s!.url, "https://www.skyscanner.com/transport/flights/tlv/fco/270310/270317/?adultsv2=2&cabinclass=economy&currency=USD&rtn=1");
  assert.equal(k!.url, "https://www.kayak.com/flights/TLV-FCO/2027-03-10/2027-03-17/2adults?sort=price_a&currency=USD");
  assert.match(flightSiteLinks(ONE_WAY)[2]!.url, /TLV-FCO\/2027-03-10\/1adults/);
});

test("links: children by age go to every site (Skyscanner ages by |, Kayak 1L for a lap infant, Google in words)", () => {
  const [g, s, k] = flightSiteLinks({ ...Q, childAges: [8, 1] });
  assert.match(new URL(g!.url).searchParams.get("q")!, /for 2 adults, 2 children \(8, 1\)/);
  assert.match(s!.url, /adultsv2=2&childrenv2=8\|1&cabinclass/);
  assert.match(k!.url, /\/2adults\/children-8-1L\?/);
});

test("small parsers: duration and stops", () => {
  assert.equal(durationIn("3 hr 55 min"), 235);
  assert.equal(durationIn("5h 10m"), 310);
  assert.equal(durationIn("10 hr"), 600);
  assert.equal(durationIn("no time"), undefined);
  assert.equal(stopsIn("Nonstop"), 0);
  assert.equal(stopsIn("2 stops"), 2);
  assert.equal(stopsIn("Wizz Air"), undefined);
});

test("extract: airline, times, stops, duration and price per card; a card with no price is dropped", () => {
  const rows = extractFlightRows("google", page("https://www.google.com/travel/flights", ONE_WAY_TEXT), ONE_WAY, "https://www.google.com/travel/flights?q=x");
  assert.equal(rows.length, 2);
  assert.deepEqual({ ...rows[0]!, id: "" }, { id: "", source: "google", airline: "Wizz Air", out: { depart: "06:10", arrive: "09:05", stops: 0, minutes: 235 }, price: 168, currency: "USD", url: "https://www.google.com/travel/flights?q=x" });
  assert.equal(rows[1]!.out.stops, 1);
  assert.equal(rows[1]!.out.minutes, 310);
  assert.equal(rows[1]!.airline, "Israir");
});

test("extract: for a return trip an unpriced leg pairs with the priced one after it; AM/PM times are read", () => {
  const rows = extractFlightRows("kayak", page("https://www.kayak.com/flights", RETURN_TEXT), Q, "https://www.kayak.com/flights/x");
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.price, 341);
  assert.deepEqual(rows[0]!.back, { depart: "17:30", arrive: "20:25", stops: 0, minutes: 235 });
  assert.equal(rows[1]!.out.depart, "06:10");
  assert.equal(rows[1]!.out.arrive, "21:05");
  assert.equal(rows[1]!.out.stops, 2);
  assert.equal(rows[1]!.back?.depart, "19:00");
  assert.equal(rows[1]!.price, 489);
  assert.equal(extractFlightRows("google", page("https://www.google.com/", "nothing useful here\n$99"), Q, "https://www.google.com/").length, 0);
});

/** A reader that serves one page per host and counts how many times each was asked. */
function reader(pages: Record<string, PageRead | undefined>, asked: string[] = []): PrivateReader {
  return async (url) => {
    const host = new URL(url).hostname;
    asked.push(host);
    return pages[host];
  };
}
const rates = () => new EcbRates((async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => ECB_XML })) as HttpFetch, undefined, () => NOW);

test("site search: one page per site, in the private tab, cached for ten minutes; a page on another site is not used", async () => {
  const asked: string[] = [];
  let now = NOW;
  const svc = new FlightSiteSearch({
    reader: () => reader({ "www.google.com": page("https://www.google.com/travel/flights", ONE_WAY_TEXT), "www.skyscanner.com": page("https://evil.example/login", ONE_WAY_TEXT), "www.kayak.com": page("https://www.kayak.com/flights", "06:10 – 09:05\nKayak Air\n€90") }, asked),
    rates: rates(),
    now: () => now,
  });
  const r = await svc.search(ONE_WAY);
  assert.deepEqual(asked, ["www.google.com", "www.skyscanner.com", "www.kayak.com"]);
  assert.equal(r.read, true);
  assert.deepEqual([...new Set(r.rows.map((x) => x.source))].sort(), ["google", "kayak"]);
  // The euro price is turned into dollars with the ECB rate (1 EUR = 1.08 USD here, so 90 EUR is 97.2 USD).
  const kayak = r.rows.find((x) => x.source === "kayak")!;
  assert.equal(kayak.currency, "USD");
  assert.equal(kayak.price, 97.2);
  assert.equal(r.note, "");
  // Again within ten minutes: nothing is asked; after that it is.
  await svc.search(ONE_WAY);
  assert.equal(asked.length, 3 + 1, "only the page that was not kept (the foreign one) is asked again");
  now += 11 * 60_000;
  await svc.search(ONE_WAY);
  assert.equal(asked.length, 3 + 1 + 3);
});

test("site search: no private browser gives the links and the reason; sites can be chosen", async () => {
  const none = await new FlightSiteSearch({ reader: () => undefined, rates: rates() }).search(ONE_WAY);
  assert.deepEqual([none.read, none.note, none.rows.length, none.links.length], [false, "no-browser", 0, 3]);
  const asked: string[] = [];
  await new FlightSiteSearch({ reader: () => reader({}, asked), rates: rates() }).search(ONE_WAY, ["kayak"]);
  assert.deepEqual(asked, ["www.kayak.com"]);
  const stopped = new AbortController();
  stopped.abort();
  assert.equal((await new FlightSiteSearch({ reader: () => reader({}), rates: rates() }).search(ONE_WAY, undefined, stopped.signal)).note, "stopped");
});

const row = (over: Partial<FlightRow>): FlightRow => ({ id: "x", source: "google", airline: "A", out: { depart: "06:10", arrive: "09:05", stops: 0 }, price: 100, currency: "USD", ...over });

test("merge: cheapest first in shekels, USD rows converted, the cheaper of a flight two sources found is kept, a day price stays", () => {
  const merged = mergeFlightRows([
    [row({ id: "a", source: "amadeus", airline: "El Al LY", price: 300, currency: "EUR", ils: 1170 })],
    [row({ id: "b", source: "google", airline: "Wizz Air", price: 168 }), row({ id: "c", source: "kayak", airline: "Wizz Air", price: 150 }), row({ id: "d", source: "google", airline: "Israir", out: { depart: "08:00", stops: 0 }, price: 400 })],
    [row({ id: "e", source: "travelpayouts", airline: "XX", out: { stops: 0 }, price: 120 }), row({ id: "f", source: "travelpayouts", airline: "XX", out: { stops: 0 }, price: 130 })],
  ], 3.6);
  assert.deepEqual(merged.map((r) => [r.id, r.ils]), [["e", 432], ["f", 468], ["c", 540], ["a", 1170], ["d", 1440]]);
  assert.equal(mergeFlightRows([[row({ price: 100 })]]).at(0)!.ils, undefined, "no rate: no shekel price made up");
});

test("text: a table with the source of every row, and why the sites were not read", () => {
  const r: FlightRowsResult = { query: Q, rows: [row({ source: "kayak", airline: "Wizz Air", ils: 605, price: 168, back: { depart: "17:30", stops: 0 } })], links: [], used: ["kayak"], readNote: "blocked", errors: ["Travelpayouts: the price lookup failed."], fetchedAt: NOW };
  const t = flightRowsText(r);
  assert.match(t, /sources: Kayak/);
  assert.match(t, /\| 1 \| Kayak \| Wizz Air \| 06:10-09:05 direct \| 17:30 direct \| \$168 \(₪605\) \|/);
  assert.match(t, /robot check/);
  assert.match(t, /Not found: Travelpayouts/);
  assert.match(flightRowsText({ ...r, rows: [], used: [], readNote: "no-browser" }), /No flights found\.[\s\S]*private browser is not available/);
});

// --- the tools: which source answers when --------------------------------------------------------------------------

const settings = (over: Partial<TravelSettings> = {}): TravelSettings => ({ amadeusHost: "test", origin: "TLV", everyHours: 6, dropPercent: 8, dropShekel: 150, ...over });
const future = `${new Date().getFullYear() + 1}-03-10`;
const futureBack = `${new Date().getFullYear() + 1}-03-17`;

/** A fake network: Travelpayouts' prices, the ECB rates and the Bank of Israel. */
function network(tpBody: (url: string, init?: HttpInit) => unknown): { http: HttpFetch; calls: string[] } {
  const calls: string[] = [];
  const http: HttpFetch = async (url, init) => {
    calls.push(url);
    if (url.includes("prices_for_dates")) {
      const b = tpBody(url, init);
      return { ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b) };
    }
    if (url.includes("eurofxref")) return { ok: true, status: 200, json: async () => ({}), text: async () => ECB_XML };
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };
  return { http, calls };
}
const tpFare = (depart: string, back: string | undefined, price: number, over: Record<string, unknown> = {}) => ({ price, departure_at: `${depart}T08:00:00+02:00`, ...(back ? { return_at: `${back}T18:00:00+02:00` } : {}), airline: "W6", flight_number: "1234", transfers: 0, return_transfers: 0, origin: "TLV", destination: "FCO", link: "/search/TLV1003FCO1", ...over });

async function tools(s: TravelSettings, http: HttpFetch, r?: PrivateReader) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-fs-"));
  const t = buildTravel(dir, () => s, async () => undefined, http, { reader: () => r });
  const list = travelTools(t);
  const run = (name: string, input: Record<string, unknown>) => list.find((x) => x.spec.name === name)!.run(input, { signal: new AbortController().signal } as never);
  return { run, t };
}

test("flights tool: with ONLY the Travelpayouts key set it answers with priced rows (not a key error), and a grid for a return trip", async () => {
  const { http, calls } = network((url) => ({ success: true, data: url.includes(`departure_at=${future}&`) || url.includes(`departure_at=${future}`) ? [tpFare(future, futureBack, 310)] : [tpFare(future, futureBack, 310), tpFare(future.slice(0, 8) + "11", futureBack, 280)] }));
  const { run } = await tools(settings({ travelpayoutsToken: "tok12345" }), http);
  const out = await run("travel_search_flights", { to: "FCO", depart: future, return: futureBack });
  assert.doesNotMatch(out.output, /needs a free/);
  assert.match(out.output, /sources: Travelpayouts/);
  assert.match(out.output, /\| Travelpayouts \| W6 \|/);
  const data = out.surface!.data as FlightRowsResult;
  assert.equal(out.surface!.kind, "flight-offers");
  assert.equal(data.rows[0]!.price, 310);
  assert.equal(data.rows[0]!.url, "https://www.aviasales.com/search/TLV1003FCO1");
  assert.ok(data.grid && Object.keys(data.grid.cells).length >= 1, "the return trip comes with its date grid");
  assert.ok(calls.some((u) => u.includes("prices_for_dates")));
});

test("flights tool: with no key at all the browser sources are the main source", async () => {
  const { http } = network(() => ({ success: true, data: [] }));
  const { run } = await tools(settings(), http, reader({ "www.google.com": page("https://www.google.com/travel/flights", RETURN_TEXT), "www.skyscanner.com": undefined, "www.kayak.com": undefined }));
  const out = await run("travel_search_flights", { to: "FCO", depart: future, return: futureBack });
  assert.match(out.output, /sources: Google Flights/);
  const data = out.surface!.data as FlightRowsResult;
  assert.equal(data.rows[0]!.source, "google");
  assert.equal(data.readNote, "", "one site gave rows, so the search was read");
  assert.deepEqual(Object.values(data.grid!.cells).map((c) => c.source), ["google"], "the grid has the asked pair only, the rest empty");
});

test("flights tool: the key text only when nothing works, and it names the free Travelpayouts key first", async () => {
  const { http } = network(() => ({ success: true, data: [] }));
  const { run } = await tools(settings(), http);
  const out = await run("travel_search_flights", { to: "FCO", depart: future });
  assert.ok(out.output.startsWith(FLIGHTS_NO_SOURCE));
  assert.ok(out.output.indexOf("Travelpayouts") < out.output.indexOf("Amadeus"));
  assert.match(out.output, /https:\/\/www\.kayak\.com\/flights\/TLV-FCO/);
  assert.equal(out.surface, undefined);
  // Asking only for a source that is not there is the same.
  const tp = await tools(settings({ travelpayoutsToken: "tok12345" }), http);
  assert.ok((await tp.run("travel_search_flights", { to: "FCO", depart: future, sources: ["kayak"] })).output.startsWith(FLIGHTS_NO_SOURCE));
});

test("flights tool: sources narrows the search and a wrong name is refused", async () => {
  assert.equal(cleanFlightSources(undefined).size, 5);
  assert.deepEqual([...cleanFlightSources(["Kayak", "google"])], ["kayak", "google"]);
  assert.throws(() => cleanFlightSources(["bing"]), /sources must be a list of/);
  assert.throws(() => cleanFlightSources("kayak"), /sources must be a list of/);
  const asked: string[] = [];
  const { http } = network(() => ({ success: true, data: [] }));
  const { run } = await tools(settings(), http, reader({}, asked));
  await run("travel_search_flights", { to: "FCO", depart: future, sources: ["skyscanner"] });
  assert.deepEqual(asked, ["www.skyscanner.com"]);
  assert.match((await run("travel_search_flights", { to: "FCO", depart: future, sources: ["bing"] })).output, /^Error: sources must be a list of/);
});

test("flight_prices: set days make a grid around them; the description tells the model when to use which flight tool", async () => {
  const q = cleanFlightPricesQuery({ to: "FCO", depart: "2027-03-10", return: "2027-03-17", spread_days: 5 }, "TLV", NOW);
  assert.deepEqual([q.month, q.returnMonth, q.depart, q.back, q.spreadDays], ["2027-03", "2027-03", "2027-03-10", "2027-03-17", 5]);
  assert.throws(() => cleanFlightPricesQuery({ to: "FCO", depart: "2027-03-10", return: "2027-03-09" }, "TLV", NOW), /return is not after depart/);
  assert.throws(() => cleanFlightPricesQuery({ to: "FCO", depart: "2027-03-10", return: "2027-03-17", spread_days: 9 }, "TLV", NOW), /spread_days/);
  assert.throws(() => cleanFlightPricesQuery({ to: "FCO" }, "TLV", NOW), /month must be/);
  const { http } = network(() => ({ success: true, data: [] }));
  const { t } = await tools(settings({ travelpayoutsToken: "tok12345" }), http);
  const list = travelTools(t);
  const d = (n: string) => list.find((x) => x.spec.name === n)!.spec.description;
  assert.match(d("flight_prices"), /when is it cheapest/);
  assert.match(d("flight_prices"), /DATE GRID/);
  assert.match(d("travel_search_flights"), /ONLY for flights on EXACT dates/);
});

// --- the grid from Travelpayouts' fares -----------------------------------------------------------------------------

/** A source that gives return fares for a month pair. */
function pairSource(fares: (q: MonthQuery) => Fare[]): FlightPrices & { calls: MonthQuery[] } {
  const calls: MonthQuery[] = [];
  return { label: "fake", calls, month: async () => [], pairs: async (q) => { calls.push(q); return fares(q); } };
}
const rf = (date: string, back: string, price: number): Fare => ({ date, returnDate: back, departAt: `${date}T08:00:00Z`, price, airline: "XX", flightNumber: "1", transfers: 0, origin: "TLV", destination: "FCO" });

test("grid service: one request per month pair, cached, the cheapest per pair, the second currency", async () => {
  const src = pairSource(() => [rf("2027-03-10", "2027-03-17", 340), rf("2027-03-10", "2027-03-17", 300), rf("2027-03-11", "2027-04-02", 290), rf("2027-03-12", "2027-03-14", 99)]);
  const svc = new FlightPricesService(() => src, new FlightPriceStore(undefined, () => NOW), rates());
  const g = await svc.grid({ from: "TLV", to: "FCO", month: "2027-03", returnMonth: "2027-04", currency2: "ILS" });
  assert.equal(src.calls.length, 1);
  assert.deepEqual([src.calls[0]!.month, src.calls[0]!.returnMonth], ["2027-03", "2027-04"]);
  assert.equal(g.grid.mode, "month");
  assert.equal(g.grid.cells["2027-03-11|2027-04-02"]!.price, 290);
  assert.equal(g.second!.currency, "ILS");
  // The same ask again is served from the cache.
  await svc.grid({ from: "TLV", to: "FCO", month: "2027-03", returnMonth: "2027-04" });
  assert.equal(src.calls.length, 1);
  // Around days near a month's end asks for each month pair the axes touch.
  const near = pairSource(() => []);
  await new FlightPricesService(() => near, new FlightPriceStore(undefined, () => NOW), rates()).grid({ from: "TLV", to: "FCO", depart: "2027-03-30", back: "2027-04-05", spread: 3 });
  assert.deepEqual(near.calls.map((c) => `${c.month}>${c.returnMonth}`).sort(), ["2027-03>2027-04", "2027-04>2027-04"]);
  // No token: a no-key error.
  await assert.rejects(new FlightPricesService(() => undefined, new FlightPriceStore(undefined, () => NOW), rates()).grid({ from: "TLV", to: "FCO", month: "2027-03", returnMonth: "2027-03" }), /No Travelpayouts token/);
});
