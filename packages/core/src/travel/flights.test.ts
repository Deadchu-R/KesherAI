import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { travelRoutes } from "../routes/travel.js";
import type { KesherServices } from "../services.js";
import { EcbRates, FlightPriceStore, FlightPricesService, parseEcb, RateLimitedError, retryAfterMs, travelpayouts, type Fare, type FlightPrices, type FlightPricesResult, type MonthQuery } from "./flights.js";
import { IlsRates } from "./ils.js";
import { TravelService } from "./service.js";
import { dayDiff, monthCalendar, SELF_TRANSFER_WARNINGS, splitSearch } from "./split-search.js";
import { FLIGHT_PRICES_NO_KEY, cleanFlightPricesQuery, travelTools } from "./tools.js";
import type { HttpFetch, HttpInit } from "./types.js";
import { TravelWatches } from "./watches.js";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const ECB_XML = "<gesmes:Envelope><Cube><Cube time='2026-11-27'><Cube currency='USD' rate='1.0800'/><Cube currency='ILS' rate='3.9420'/></Cube></Cube></gesmes:Envelope>";

/** A fare with defaults (one-way, 3 h flight). */
function fare(date: string, price: number, over: Partial<Fare> = {}): Fare {
  return { date, departAt: `${date}T08:00:00Z`, price, airline: "XX", flightNumber: "1", transfers: 0, minutes: 180, origin: "TLV", destination: "FCO", ...over };
}

/** A fake network answering by URL fragment; records calls. */
function fakeHttp(routes: Array<[string, (url: string, init?: HttpInit) => { status?: number; body?: unknown; text?: string; headers?: Record<string, string> }]>): { http: HttpFetch; calls: Array<{ url: string; init?: HttpInit }> } {
  const calls: Array<{ url: string; init?: HttpInit }> = [];
  const http: HttpFetch = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const r = routes.find(([frag]) => url.includes(frag));
    if (!r) throw new Error("offline");
    const out = r[1](url, init);
    const status = out.status ?? 200;
    const h = out.headers ?? {};
    return { ok: status < 400, status, json: async () => out.body, text: async () => out.text ?? JSON.stringify(out.body), headers: { get: (n: string) => h[n.toLowerCase()] ?? null } };
  };
  return { http, calls };
}

/** A fake month source with a call counter. */
function fakeSource(fn: (q: MonthQuery) => Fare[] | Error): FlightPrices & { calls: MonthQuery[] } {
  const calls: MonthQuery[] = [];
  return {
    label: "fake",
    calls,
    async month(q) {
      calls.push(q);
      const r = fn(q);
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

test("travelpayouts: one request per month with the token in a header (not the URL), reduced to the best per day", async () => {
  const { http, calls } = fakeHttp([
    [
      "prices_for_dates",
      () => ({
        body: {
          success: true,
          data: [
            { origin: "TLV", destination: "ROM", origin_airport: "TLV", destination_airport: "FCO", price: 120, airline: "LY", flight_number: "381", departure_at: "2027-03-12T06:10:00+02:00", transfers: 0, duration_to: 235, link: "/search/TLV1203ROM1?t=x" },
            { origin: "TLV", destination: "ROM", origin_airport: "TLV", destination_airport: "FCO", price: 90, airline: "W6", flight_number: "2", departure_at: "2027-03-12T22:00:00+02:00", transfers: 1, duration_to: 400, link: "//evil.example/x" },
            { price: 200, airline: "AZ", departure_at: "2027-03-12T09:00:00+02:00", transfers: 0 },
            { price: 0, departure_at: "2027-03-13T09:00:00+02:00" },
          ],
        },
      }),
    ],
  ]);
  const src = travelpayouts({ token: "tp_secret_token_1", http });
  const fares = await src.month({ from: "TLV", to: "ROM", month: "2027-03", currency: "USD" });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0]!.url.includes("tp_secret_token_1"));
  assert.equal(calls[0]!.init!.headers!["X-Access-Token"], "tp_secret_token_1");
  assert.match(calls[0]!.url, /origin=TLV&destination=ROM&departure_at=2027-03&one_way=true&direct=false&sorting=price&limit=1000&page=1&currency=usd/);
  assert.ok(calls[0]!.init!.signal, "a timeout signal is set");
  // The cheapest (1 stop) and the cheapest direct of the day are kept; the dearer direct one is dropped.
  assert.deepEqual(fares.map((f) => [f.date, f.price, f.transfers]), [["2027-03-12", 90, 1], ["2027-03-12", 120, 0]]);
  assert.equal(fares[1]!.url, "https://www.aviasales.com/search/TLV1203ROM1?t=x");
  assert.equal(fares[0]!.url, undefined, "a link off Aviasales' site is not kept");
  assert.equal(fares[1]!.minutes, 235);
  // A return month asks for return tickets.
  await src.month({ from: "TLV", to: "ROM", month: "2027-03", returnMonth: "2027-04", currency: "USD" });
  assert.match(calls[1]!.url, /return_at=2027-04&one_way=false/);
});

test("travelpayouts: 429 gives the Retry-After wait; a refused token says so without the token", async () => {
  const { http } = fakeHttp([["prices_for_dates", () => ({ status: 429, headers: { "retry-after": "120" } })]]);
  await assert.rejects(travelpayouts({ token: "tok12345", http }).month({ from: "TLV", to: "ROM", month: "2027-03", currency: "USD" }), (e: unknown) => e instanceof RateLimitedError && e.retryAfterMs === 120_000);
  const bad = fakeHttp([["prices_for_dates", () => ({ status: 401 })]]);
  await assert.rejects(travelpayouts({ token: "tok12345", http: bad.http }).month({ from: "TLV", to: "ROM", month: "2027-03", currency: "USD" }), (e: Error) => /refused the token/.test(e.message) && !e.message.includes("tok12345"));
  assert.equal(retryAfterMs(null, NOW), 60_000);
  assert.equal(retryAfterMs(new Date(NOW + 30_000).toUTCString(), NOW), 30_000);
  assert.equal(retryAfterMs("999999", NOW), 30 * 60_000, "capped");
});

test("store: a month is cached on disk for an hour per (route, month, currency)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-flights-"));
  const file = join(dir, "travel-flight-prices.json");
  let now = NOW;
  const src = fakeSource(() => [fare("2027-03-12", 100)]);
  const store = new FlightPriceStore(file, () => now);
  const q: MonthQuery = { from: "TLV", to: "FCO", month: "2027-03", currency: "USD" };
  await store.month(src, q);
  const hit = await store.month(src, q);
  assert.equal(src.calls.length, 1, "cache hit");
  assert.equal(hit.stale, false);
  await store.month(src, { ...q, currency: "EUR" });
  assert.equal(src.calls.length, 2, "another currency is another entry");
  // A new store reads the file.
  const again = new FlightPriceStore(file, () => now);
  assert.equal((await again.month(src, q)).fares[0]!.price, 100);
  assert.equal(src.calls.length, 2);
  assert.match(await readFile(file, "utf8"), /TLV\|FCO\|2027-03\|-\|USD/);
  now += 3600_001;
  await again.month(src, q);
  assert.equal(src.calls.length, 3, "after an hour it asks again");
});

test("store: after a 429 it waits (stale data served, else a wait message) and asks again after Retry-After", async () => {
  let now = NOW;
  let limited = true;
  const src = fakeSource(() => (limited ? new RateLimitedError(120_000) : [fare("2027-03-12", 80)]));
  const store = new FlightPriceStore(undefined, () => now);
  const q: MonthQuery = { from: "TLV", to: "FCO", month: "2027-03", currency: "USD" };
  await assert.rejects(store.month(src, q), RateLimitedError);
  assert.equal(store.cooldownLeft(), 120_000);
  await assert.rejects(store.month(src, { ...q, month: "2027-04" }), /try again in 120 s/);
  assert.equal(src.calls.length, 1, "nothing is sent during the cooldown");
  now += 120_000;
  limited = false;
  assert.equal((await store.month(src, q)).fares[0]!.price, 80);
  // Old data are served (marked stale) while a later cooldown runs.
  now += 3600_001;
  limited = true;
  const stale = await store.month(src, q);
  assert.equal(stale.stale, true);
  assert.equal(stale.fares[0]!.price, 80);
});

test("ecb: USD to a second currency from the daily XML, cached 24 h; unreachable with no table → none", async () => {
  const t = parseEcb(ECB_XML, NOW)!;
  assert.equal(t.date, "2026-11-27");
  assert.equal(t.rates.EUR, 1);
  const { http, calls } = fakeHttp([["eurofxref-daily.xml", () => ({ text: ECB_XML })]]);
  const dir = await mkdtemp(join(tmpdir(), "kesher-ecb-"));
  const rates = new EcbRates(http, join(dir, "ecb.json"), () => NOW);
  const r = (await rates.usdTo("ILS"))!;
  assert.ok(Math.abs(r.rate - 3.942 / 1.08) < 1e-9);
  assert.equal(r.date, "2026-11-27");
  assert.equal((await rates.usdTo("EUR"))!.rate.toFixed(4), (1 / 1.08).toFixed(4));
  assert.equal(calls.length, 1, "cached");
  assert.equal(await rates.usdTo("XYZ"), undefined);
  const offline = new EcbRates(async () => Promise.reject(new Error("offline")), undefined, () => NOW);
  assert.equal(await offline.usdTo("ILS"), undefined);
});

test("split search: kinds, ranking, hub gaps and the self-transfer warnings", () => {
  const out = [fare("2027-03-10", 300), fare("2027-03-11", 220, { transfers: 1 })];
  const hubs = [
    {
      hub: "ATH",
      first: [fare("2027-03-10", 60, { destination: "ATH", minutes: 120 })],
      second: [
        fare("2027-03-10", 50, { origin: "ATH", departAt: "2027-03-10T11:00:00Z" }), // 1 h after landing: too short
        fare("2027-03-12", 70, { origin: "ATH" }), // 2 days later
        fare("2027-03-15", 10, { origin: "ATH" }), // 5 days later: too long
      ],
    },
  ];
  const one = splitSearch({ from: "TLV", to: "FCO", returnTrip: false, out, hubs });
  assert.deepEqual(one.map((o) => [o.kind, o.total]), [["self-transfer", 130], ["connection", 220], ["direct", 300]]);
  const st = one[0]!;
  assert.deepEqual(st.warnings, [...SELF_TRANSFER_WARNINGS]);
  assert.deepEqual([st.hub, st.gapDays, st.gapHours], ["ATH", 2, 46]);
  assert.ok(one.filter((o) => o.kind !== "self-transfer").every((o) => o.warnings.length === 0));
  assert.equal(one[2]!.direct, true);
  // Same-day connections need the minimum time.
  const sameDay = splitSearch({ from: "TLV", to: "FCO", returnTrip: false, out: [], hubs: [{ hub: "ATH", first: hubs[0]!.first, second: [fare("2027-03-10", 40, { origin: "ATH", departAt: "2027-03-10T14:00:00Z" })] }] });
  assert.deepEqual([sameDay[0]!.gapDays, sameDay[0]!.gapHours], [0, 4]);
  assert.equal(splitSearch({ from: "TLV", to: "FCO", returnTrip: false, out: [], hubs: [{ hub: "ATH", first: hubs[0]!.first, second: [fare("2027-03-10", 40, { origin: "ATH", departAt: "2027-03-10T14:00:00Z" })] }], minConnectionHours: 5 }).length, 0);
  assert.equal(splitSearch({ from: "TLV", to: "FCO", returnTrip: false, out: [], hubs, maxGapDays: 1 }).length, 0, "a 2-day wait is over the limit");
});

test("split search: return trips rank a return ticket, two one-ways and a self-transfer with the way home", () => {
  const back = [fare("2027-04-02", 90, { origin: "FCO", destination: "TLV" }), fare("2027-03-10", 5, { origin: "FCO", destination: "TLV" })];
  const r = splitSearch({
    from: "TLV",
    to: "FCO",
    returnTrip: true,
    out: [fare("2027-03-10", 100)],
    back,
    roundTrips: [fare("2027-03-10", 250, { returnDate: "2027-04-02", returnTransfers: 1 })],
    hubs: [{ hub: "ATH", first: [fare("2027-03-10", 30, { destination: "ATH" })], second: [fare("2027-03-11", 30, { origin: "ATH" })] }],
    limit: 1,
  });
  assert.deepEqual(r.map((o) => [o.kind, o.total, o.legs.length]), [["self-transfer", 150, 3], ["one-ways", 190, 2], ["round-trip", 250, 1]], "the limit keeps the cheapest of each kind too");
  assert.equal(r[1]!.legs[1]!.date, "2027-04-02", "the way home leaves after the way out (not the same day)");
  assert.equal(r[2]!.direct, false);
  assert.equal(dayDiff("2027-02-27", "2027-03-02"), 3);
});

test("calendar: cheapest per day and cheapest direct per day", () => {
  const days = monthCalendar([fare("2027-03-02", 90, { transfers: 1 }), fare("2027-03-02", 130), fare("2027-03-01", 70, { transfers: 2 })]);
  assert.deepEqual(days.map((d) => [d.date, d.price, d.direct]), [["2027-03-01", 70, null], ["2027-03-02", 90, 130]]);
});

test("service: calendar, options and the second currency; USD only when no rate", async () => {
  const src = fakeSource((q) => (q.to === "ATH" ? [fare("2027-03-10", 40, { destination: "ATH" })] : q.from === "ATH" ? (q.month === "2027-03" ? [fare("2027-03-11", 40, { origin: "ATH" })] : new Error("x")) : [fare("2027-03-10", 200)]));
  const okRates = new EcbRates(fakeHttp([["eurofxref", () => ({ text: ECB_XML })]]).http, undefined, () => NOW);
  const svc = new FlightPricesService(() => src, new FlightPriceStore(undefined, () => NOW), okRates);
  const r = await svc.search({ from: "TLV", to: "FCO", month: "2027-03", currency2: "ILS", hubs: ["ATH"] });
  assert.equal(r.currency, "USD");
  assert.equal(r.second!.currency, "ILS");
  assert.ok(r.second!.rate > 3.6 && r.second!.rate < 3.7);
  assert.equal(r.calendar.out[0]!.price, 200);
  assert.equal(r.options[0]!.kind, "self-transfer");
  assert.equal(r.options[0]!.total, 80);
  assert.equal(r.errors.length, 1, "the hub's next month failed, shown as a note");
  assert.ok(src.calls.every((q) => q.currency === "USD"), "prices are fetched in USD; the second currency is converted here");
  const noRates = new EcbRates(async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }), undefined, () => NOW);
  const usd = await new FlightPricesService(() => src, new FlightPriceStore(undefined, () => NOW), noRates).search({ from: "TLV", to: "FCO", month: "2027-03", currency2: "ILS" });
  assert.equal(usd.second, null);
});

/** The travel tools with a month-price service. */
function tools(source: FlightPrices | undefined) {
  const service = new TravelService(() => ({ amadeusHost: "test", origin: "TLV", everyHours: 6, dropPercent: 8, dropShekel: 150 }), async () => Promise.reject(new Error("offline")), new IlsRates(async () => Promise.reject(new Error("offline"))));
  const watches = new TravelWatches(join(tmpdir(), `kesher-w-${process.pid}-${Math.random()}.json`), { notify: async () => undefined, rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }), price: async () => ({ error: "x" }) });
  const flights = new FlightPricesService(() => source, new FlightPriceStore(undefined, () => NOW), new EcbRates(async () => Promise.reject(new Error("offline"))));
  return travelTools({ service, watches, flights });
}

test("flight_prices: without a key it says where to add one (he + en), never asks for the key in the chat", async () => {
  const t = tools(undefined).find((x) => x.spec.name === "flight_prices")!;
  const out = await t.run({ to: "FCO", month: "2027-03" }, { signal: new AbortController().signal } as never);
  assert.equal(out.output, FLIGHT_PRICES_NO_KEY);
  assert.match(out.output, /הגדרות › נסיעות/);
  assert.match(out.output, /Settings › Travel/);
  assert.equal(out.surface, undefined);
});

test("flight_prices: returns the surface data and a short summary", async () => {
  const t = tools(fakeSource(() => [fare("2027-03-10", 150)])).find((x) => x.spec.name === "flight_prices")!;
  const out = await t.run({ to: "fco", month: "2027-03-01", currency2: "nis" }, { signal: new AbortController().signal } as never);
  assert.equal(out.surface!.kind, "flight-prices");
  assert.equal((out.surface!.data as { calendar: { out: unknown[] } }).calendar.out.length, 1);
  assert.match(out.output, /TLV→FCO 2027-03/);
  assert.match(out.output, /USD only/);
  assert.match(out.output, /never book/);
  assert.match((await t.run({ to: "FCO", month: "2020-01" }, { signal: new AbortController().signal } as never)).output, /in the past/);
});

test("cleanFlightPricesQuery: shekels are the default second currency, USD alone only when asked", () => {
  assert.equal(cleanFlightPricesQuery({ to: "ROM", month: "2027-03" }, "TLV", NOW).currency2, "ILS");
  assert.equal(cleanFlightPricesQuery({ to: "ROM", month: "2027-03", currency2: "eur" }, "TLV", NOW).currency2, "EUR");
  assert.equal(cleanFlightPricesQuery({ to: "ROM", month: "2027-03", currency2: "usd" }, "TLV", NOW).currency2, undefined);
});

test("cleanFlightPricesQuery: codes, months, hubs", () => {
  assert.deepEqual(cleanFlightPricesQuery({ to: "rom", month: "2027-03", return_month: "2027-04", currency2: "ils", hubs: ["ath", "ATH", "TLV"] }, "TLV", NOW), { from: "TLV", to: "ROM", month: "2027-03", returnMonth: "2027-04", currency2: "ILS", hubs: ["ATH"] });
  assert.throws(() => cleanFlightPricesQuery({ to: "ROM", month: "2027-03", return_month: "2027-02" }, "TLV", NOW), /before month/);
  assert.throws(() => cleanFlightPricesQuery({ to: "Rome!", month: "2027-03" }, "TLV", NOW), /IATA/);
  assert.throws(() => cleanFlightPricesQuery({ to: "ROM", month: "2027-03", hubs: ["ATH", "IST", "BUD", "VIE"] }, "TLV", NOW), /At most 3/);
});

test("PUT /api/travel/key stores the token (for the sealed config) and never returns it", async () => {
  let saved = 0;
  const s = { config: { travel: { amadeusHost: "test", origin: "TLV", everyHours: 6, dropPercent: 8, dropShekel: 150 } }, saveConfig: async () => void saved++ } as unknown as KesherServices;
  const app = Fastify();
  const rates = { current: async () => undefined } as unknown as IlsRates;
  const watches = { all: async () => [] } as unknown as TravelWatches;
  await travelRoutes(app, s, watches, rates);
  const token = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
  const put = await app.inject({ method: "PUT", url: "/api/travel/key", payload: { provider: "travelpayouts", key: token } });
  assert.equal(put.statusCode, 200);
  assert.ok(!put.body.includes(token));
  assert.deepEqual(put.json(), { ok: true, set: true });
  assert.equal((s.config.travel as { travelpayoutsToken?: string }).travelpayoutsToken, token);
  assert.equal(saved, 1);
  const get = await app.inject({ url: "/api/travel" });
  assert.ok(!get.body.includes(token));
  assert.equal(get.json().keys.travelpayouts, true);
  assert.equal((await app.inject({ method: "PUT", url: "/api/travel/key", payload: { provider: "travelpayouts", key: "bad key with spaces" } })).statusCode, 400);
  assert.equal((await app.inject({ method: "PUT", url: "/api/travel/key", payload: { provider: "other", key: token } })).statusCode, 400);
  const clear = await app.inject({ method: "PUT", url: "/api/travel/key", payload: { provider: "travelpayouts", key: null } });
  assert.deepEqual(clear.json(), { ok: true, set: false });
  assert.equal((s.config.travel as { travelpayoutsToken?: string }).travelpayoutsToken, undefined);
  // From another device (not this computer) it is refused.
  assert.equal((await app.inject({ method: "PUT", url: "/api/travel/key", remoteAddress: "192.168.1.20", payload: { provider: "travelpayouts", key: token } })).statusCode, 403);
  await app.close();
});

const run = async (source: FlightPrices, input: Record<string, unknown>) => {
  const t = tools(source).find((x) => x.spec.name === "flight_prices")!;
  return t.run(input, { signal: new AbortController().signal } as never);
};

/** February 2027: the cheap days are early, the allowed ones (after the 25th) are dearer. */
const february = (): FlightPrices => {
  const fly = (date: string, price: number, more: Partial<Fare> = {}) => fare(date, price, more);
  const home = (date: string, price: number) => fare(date, price, { origin: "FCO", destination: "TLV" });
  const trip = (date: string, back: string, price: number) => fly(date, price, { returnDate: back });
  const month = async (q: MonthQuery) =>
    q.returnMonth
      ? [trip("2027-02-08", "2027-02-15", 40), trip("2027-02-26", "2027-02-28", 210)]
      : q.from === "FCO"
        ? [home("2027-02-10", 10), home("2027-02-28", 90)]
        : [fly("2027-02-08", 20), fly("2027-02-20", 30), fly("2027-02-26", 120), fly("2027-02-27", 110)];
  return { label: "fake", month, pairs: month };
};

test("flight_prices: only after 25.2 shows no earlier day in the options, the grid, the card's data or the text", async () => {
  const out = await run(february(), { to: "FCO", month: "2027-02", return_month: "2027-02", earliest_depart: "2027-02-26" });
  const data = out.surface!.data as FlightPricesResult;
  assert.deepEqual(data.calendar.out.map((d) => d.date), ["2027-02-26", "2027-02-27"]);
  assert.deepEqual(data.calendar.back!.map((d) => d.date), ["2027-02-28"]);
  assert.ok(data.options.length > 0 && data.grid!.departDates.length > 0);
  assert.ok(data.grid!.departDates.every((d) => d >= "2027-02-26"));
  assert.ok(Object.keys(data.grid!.cells).every((k) => k >= "2027-02-26"));
  const days = (s: string) => s.match(/2027-\d\d-\d\d/g) ?? [];
  assert.ok(days(JSON.stringify(data)).every((d) => d >= "2027-02-26"), JSON.stringify(data));
  assert.ok(days(out.output).every((d) => d >= "2027-02-26"), out.output);
  assert.match(out.output, /departure on or after 2027-02-26/);
});

test("flight_prices: depart alone answers for that day, and says when nobody has a price for it", async () => {
  const priced = await run(february(), { to: "FCO", depart: "2027-02-26" });
  const data = priced.surface!.data as FlightPricesResult;
  assert.deepEqual(data.asked, { depart: "2027-02-26", price: 120 });
  assert.match(priced.output, /Asked day 2027-02-26: \$120/);
  assert.doesNotMatch(priced.output, /Cheapest day out/);
  const both = await run(february(), { to: "FCO", depart: "2027-02-26", return_month: "2027-02" });
  assert.equal((both.surface!.data as FlightPricesResult).asked!.price, 210, "a return search answers with a return trip's price");
  const missing = await run(february(), { to: "FCO", depart: "2027-02-25", earliest_depart: "2027-02-21" });
  const m = missing.surface!.data as FlightPricesResult;
  assert.deepEqual(m.asked, { depart: "2027-02-25" });
  assert.deepEqual(m.nearest!.map((n) => n.date), ["2027-02-26", "2027-02-27"]);
  assert.match(missing.output, /No price found for the asked day 2027-02-25\. Closest allowed days/);
  assert.match(missing.output, /Options on OTHER days/);
});

test("flight_prices: nothing allowed this month offers the next month's days; latest limits hold", async () => {
  const src = fakeSource((q) => (q.month === "2027-03" ? [fare("2027-03-02", 80)] : [fare("2027-02-08", 20)]));
  const out = await run(src, { to: "FCO", month: "2027-02", earliest_depart: "2027-02-26" });
  assert.deepEqual((out.surface!.data as FlightPricesResult).nearest, [{ date: "2027-03-02", price: 80 }]);
  assert.doesNotMatch(out.output, /2027-02-08/);
  const back = await run(february(), { to: "FCO", month: "2027-02", return_month: "2027-02", latest_return: "2027-02-20" });
  const data = back.surface!.data as FlightPricesResult;
  assert.ok(data.options.every((o) => o.legs.every((l) => l.date <= "2027-02-20" && (l.returnDate ?? l.date) <= "2027-02-20")));
  assert.throws(() => cleanFlightPricesQuery({ to: "FCO", depart: "2027-02-20", earliest_depart: "2027-02-26" }, "TLV", NOW), /outside the user's date limits/);
  assert.throws(() => cleanFlightPricesQuery({ to: "FCO", earliest_depart: "2027-02-26", latest_depart: "2027-02-20" }, "TLV", NOW), /before earliest/);
});
