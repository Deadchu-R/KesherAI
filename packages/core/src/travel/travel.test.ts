import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { amadeus } from "./amadeus.js";
import { duffel } from "./duffel.js";
import { rowFromOffer } from "./flight-sites.js";
import { flightsText } from "./format.js";
import { IlsRates, parseBoi } from "./ils.js";
import { buildTravel } from "./index.js";
import { passengersText, seatedTravellers } from "./types.js";
import { cleanFlightQuery, cleanStayQuery, NO_KEY_TEXT, TravelService, type TravelSettings } from "./service.js";
import { travelTools } from "./tools.js";
import type { HttpFetch, HttpInit } from "./types.js";
import { detectDrop, isDue, MAX_HISTORY, MAX_POLLS_PER_DAY, MAX_WATCHES, TravelWatches, type Watch } from "./watches.js";

/** A fake network: answers by URL fragment, records every call. */
function fakeHttp(routes: Array<[string, (init?: HttpInit) => unknown | { status: number; body: unknown }]>): { http: HttpFetch; calls: Array<{ url: string; init?: HttpInit }> } {
  const calls: Array<{ url: string; init?: HttpInit }> = [];
  const http: HttpFetch = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const r = routes.find(([frag]) => url.includes(frag));
    if (!r) return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    const out = r[1](init) as { status?: number; body?: unknown } | unknown;
    const status = typeof out === "object" && out && "status" in out ? Number((out as { status: number }).status) : 200;
    const body = typeof out === "object" && out && "status" in out ? (out as { body: unknown }).body : out;
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { http, calls };
}

const NOW = Date.parse("2026-11-28T10:00:00");
const BOI = { exchangeRates: [{ key: "USD", currentExchangeRate: 3.6, unit: 1, lastUpdate: "2026-11-27T12:00:00Z" }, { key: "EUR", currentExchangeRate: 3.9, unit: 1, lastUpdate: "2026-11-27T12:00:00Z" }, { key: "JPY", currentExchangeRate: 2.4, unit: 100, lastUpdate: "2026-11-27T12:00:00Z" }] };
const AMADEUS_OFFERS = {
  data: [
    { id: "1", validatingAirlineCodes: ["LY"], price: { currency: "EUR", grandTotal: "400.00" }, itineraries: [{ duration: "PT4H35M", segments: [{ departure: { at: "2027-03-12T06:10:00" }, arrival: { at: "2027-03-12T09:05:00" }, carrierCode: "LY" }] }, { duration: "PT4H50M", segments: [{ departure: { at: "2027-03-19T10:00:00" }, arrival: { at: "2027-03-19T14:50:00" }, carrierCode: "LY" }] }] },
    { id: "2", validatingAirlineCodes: ["AZ"], price: { currency: "EUR", grandTotal: "300.00" }, itineraries: [{ duration: "PT8H", segments: [{ departure: { at: "2027-03-12T05:20:00" }, arrival: { at: "2027-03-12T07:00:00" }, carrierCode: "AZ" }, { departure: { at: "2027-03-12T08:00:00" }, arrival: { at: "2027-03-12T09:40:00" }, carrierCode: "AZ" }] }] },
  ],
  dictionaries: { carriers: { LY: "EL AL ISRAEL AIRLINES", AZ: "ITA AIRWAYS" } },
};
const settings = (over: Partial<TravelSettings> = {}): TravelSettings => ({ amadeusKey: "AK", amadeusSecret: "AS", amadeusHost: "test", origin: "TLV", everyHours: 6, dropPercent: 8, dropShekel: 150, ...over });

test("amadeus: signs in with client credentials on the chosen host and maps flight offers", async () => {
  const { http, calls } = fakeHttp([
    ["/v1/security/oauth2/token", () => ({ access_token: "tok", expires_in: 1799 })],
    ["/v2/shopping/flight-offers", () => AMADEUS_OFFERS],
  ]);
  const p = amadeus({ key: "AK", secret: "AS", host: "test", http, now: () => NOW });
  const offers = await p.searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", return: "2027-03-19", adults: 1, cabin: "economy" });
  assert.equal(calls[0]!.url, "https://test.api.amadeus.com/v1/security/oauth2/token");
  assert.match(calls[0]!.init!.body!, /grant_type=client_credentials&client_id=AK&client_secret=AS/);
  assert.match(calls[1]!.url, /^https:\/\/test\.api\.amadeus\.com\/v2\/shopping\/flight-offers\?originLocationCode=TLV&destinationLocationCode=FCO&departureDate=2027-03-12&adults=1&travelClass=ECONOMY&max=20&returnDate=2027-03-19$/);
  assert.equal(calls[1]!.init!.headers!.Authorization, "Bearer tok");
  assert.equal(offers.length, 2);
  assert.deepEqual({ a: offers[0]!.airline, n: offers[0]!.airlineName, il: offers[0]!.israeli, price: offers[0]!.price, cur: offers[0]!.currency, stops: offers[0]!.out.stops, min: offers[0]!.out.minutes }, { a: "LY", n: "El Al", il: true, price: 400, cur: "EUR", stops: 0, min: 275 });
  assert.equal(offers[0]!.back?.departAt, "2027-03-19T10:00:00");
  assert.equal(offers[1]!.out.stops, 1);
  assert.equal(offers[1]!.airlineName, "Ita Airways");
  // The token is reused; production uses the other host.
  await p.searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "business" });
  assert.equal(calls.filter((c) => c.url.includes("oauth2")).length, 1);
  assert.match(calls[2]!.url, /travelClass=BUSINESS/);
  const prod = amadeus({ key: "AK", secret: "AS", host: "production", http });
  await prod.searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" });
  assert.ok(calls.some((c) => c.url.startsWith("https://api.amadeus.com/v1/security")));
});

test("amadeus: a refused key gives a clear error that never holds the key", async () => {
  const { http } = fakeHttp([["/v1/security/oauth2/token", () => ({ status: 401, body: { error: "invalid_client" } })]]);
  await assert.rejects(amadeus({ key: "SECRET-KEY", secret: "SECRET-SEC", host: "test", http }).searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" }), (e: Error) => /refused the key/.test(e.message) && !/SECRET/.test(e.message));
});

test("amadeus: stays look up the city code, then the hotels' offers", async () => {
  const { http, calls } = fakeHttp([
    ["/v1/security/oauth2/token", () => ({ access_token: "tok", expires_in: 1799 })],
    ["/locations/cities", () => ({ data: [{ iataCode: "ROM" }] })],
    ["/hotels/by-city", () => ({ data: [{ hotelId: "H1" }, { hotelId: "H2" }] })],
    ["/v3/shopping/hotel-offers", () => ({ data: [{ hotel: { hotelId: "H1", name: "HOTEL COLOSSEO" }, offers: [{ id: "o1", price: { currency: "EUR", total: "700.00" } }] }] })],
  ]);
  const stays = await amadeus({ key: "k", secret: "s", host: "test", http }).searchStays({ city: "Rome", checkin: "2027-03-12", checkout: "2027-03-19", guests: 2 });
  assert.match(calls.find((c) => c.url.includes("hotel-offers"))!.url, /hotelIds=H1%2CH2&adults=2&checkInDate=2027-03-12&checkOutDate=2027-03-19/);
  assert.deepEqual(stays.map((s) => [s.name, s.price, s.currency, s.nights]), [["HOTEL COLOSSEO", 700, "EUR", 7]]);
});

test("duffel: one offer request with the token, search only, offers mapped and sorted", async () => {
  const { http, calls } = fakeHttp([["/air/offer_requests", () => ({ data: { offers: [
    { id: "off_2", total_amount: "500.00", total_currency: "USD", owner: { iata_code: "6H", name: "Israir Airlines" }, slices: [{ duration: "PT4H", segments: [{ departing_at: "2027-03-12T06:00:00", arriving_at: "2027-03-12T09:00:00" }] }, { duration: "PT4H", segments: [{ departing_at: "2027-03-19T10:00:00", arriving_at: "2027-03-19T14:00:00" }] }] },
    { id: "off_1", total_amount: "300.00", total_currency: "USD", owner: { iata_code: "W6", name: "Wizz Air" }, slices: [{ duration: "PT5H", segments: [{ departing_at: "2027-03-12T02:00:00", arriving_at: "2027-03-12T05:00:00" }] }] },
  ] } })]]);
  const p = duffel({ token: "duffel_test_x", http });
  const offers = await p.searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", return: "2027-03-19", adults: 2, cabin: "premium_economy" });
  const sent = JSON.parse(calls[0]!.init!.body!) as { data: { slices: unknown[]; passengers: unknown[]; cabin_class: string } };
  assert.equal(calls[0]!.init!.headers!.Authorization, "Bearer duffel_test_x");
  assert.equal(calls[0]!.init!.headers!["Duffel-Version"], "v2");
  assert.equal(sent.data.slices.length, 2);
  assert.equal(sent.data.passengers.length, 2);
  assert.equal(sent.data.cabin_class, "premium_economy");
  assert.ok(calls.every((c) => !/\/air\/orders|payments/.test(c.url)), "no order or payment is ever made");
  assert.deepEqual(offers.map((o) => [o.id, o.israeli]), [["off_1", false], ["off_2", true]]);
  await assert.rejects(p.searchStays({ city: "Rome", checkin: "2027-03-12", checkout: "2027-03-19", guests: 2 }), /not supported/);
});

test("shekels: Bank of Israel table parsed (per unit), cached 24 h, stale kept when the bank fails", async () => {
  const t = parseBoi(BOI, NOW)!;
  assert.equal(t.date, "2026-11-27");
  assert.ok(Math.abs(t.rates.JPY! - 0.024) < 1e-9);
  let clock = NOW;
  let fail = false;
  const { http, calls } = fakeHttp([["boi.org.il/PublicApi/GetExchangeRates", () => (fail ? { status: 503, body: {} } : BOI)]]);
  const dir = await mkdtemp(join(tmpdir(), "kesher-ils-"));
  const rates = new IlsRates(http, join(dir, "r.json"), () => clock);
  assert.deepEqual(await rates.toIls(100, "EUR"), { ils: 390, date: "2026-11-27", stale: false });
  assert.equal((await rates.toIls(10, "ils"))?.ils, 10);
  clock += 23 * 3600_000;
  await rates.toIls(1, "USD");
  assert.equal(calls.length, 1, "fresh for 24 h: one request");
  // A new run reads the file instead of asking.
  await new IlsRates(http, join(dir, "r.json"), () => clock).toIls(1, "USD");
  assert.equal(calls.length, 1);
  clock += 2 * 3600_000;
  fail = true;
  const old = await rates.toIls(100, "USD");
  assert.deepEqual(old, { ils: 360, date: "2026-11-27", stale: true });
  assert.equal(calls.length, 2);
  assert.equal(await rates.toIls(1, "XYZ"), undefined);
  assert.equal(await new IlsRates(http, undefined, () => clock).toIls(1, "USD"), undefined, "no table at all: no shekel price");
});

test("service: no key says where to add one; Israeli airlines flagged; sorted by shekels; one provider failing does not hide the other", async () => {
  const none = new TravelService(() => settings({ amadeusKey: undefined, amadeusSecret: undefined }), fakeHttp([]).http, new IlsRates(fakeHttp([]).http, undefined, () => NOW));
  const q = cleanFlightQuery({ to: "FCO", depart: "2027-03-12" }, "TLV", NOW);
  assert.equal(q.from, "TLV", "TLV is the default origin");
  const r0 = await none.searchFlights(q);
  assert.ok(r0.noKey);
  assert.equal(flightsText(q, r0), NO_KEY_TEXT);
  assert.match(NO_KEY_TEXT, /Settings › Travel/);

  const { http } = fakeHttp([
    ["oauth2/token", () => ({ access_token: "t", expires_in: 1799 })],
    ["flight-offers", () => AMADEUS_OFFERS],
    ["offer_requests", () => ({ status: 500, body: { errors: [{ title: "Boom" }] } })],
    ["GetExchangeRates", () => BOI],
  ]);
  const svc = new TravelService(() => settings({ duffelToken: "d" }), http, new IlsRates(http, undefined, () => NOW));
  const r = await svc.searchFlights({ ...q, return: "2027-03-19" });
  assert.deepEqual(r.offers.map((o) => [o.airline, o.ils]), [["AZ", 1170], ["LY", 1560]]);
  assert.deepEqual(r.used, ["Amadeus"]);
  assert.match(r.errors[0]!, /Duffel: Boom/);
  const text = flightsText(q, r);
  assert.match(text, /\| 2 \| El Al LY ★ \| 12 Mar 06:10 → 09:05 \| 19 Mar 10:00 → 14:50 \| 0 \| ₪1,560 \(€400\) \|/);
  assert.match(text, /\| 1 \| Ita Airways AZ \| .* \| 1 \| ₪1,170 \(€300\) \|/);
  assert.match(text, /sample fares/);
  assert.match(text, /Bank of Israel rate of 2026-11-27/);
  assert.match(text, /does not book or pay/);
});

test("queries: codes, dates and counts are checked", () => {
  assert.throws(() => cleanFlightQuery({ to: "Rome", depart: "2027-03-12" }, "TLV", NOW), /3-letter airport code/);
  assert.throws(() => cleanFlightQuery({ to: "FCO", depart: "2026-11-01" }, "TLV", NOW), /in the past/);
  assert.throws(() => cleanFlightQuery({ to: "FCO", depart: "2027-03-12", return: "2027-03-01" }, "TLV", NOW), /before depart/);
  assert.throws(() => cleanFlightQuery({ to: "TLV", depart: "2027-03-12" }, "TLV", NOW), /same airport/);
  assert.throws(() => cleanFlightQuery({ to: "FCO", depart: "2027-03-12", adults: 12 }, "TLV", NOW), /adults/);
  assert.equal(cleanFlightQuery({ from: "tlv", to: "fco", depart: "2027-03-12", cabin: "Business" }, "TLV", NOW).cabin, "business");
  assert.throws(() => cleanStayQuery({ city: "Rome", checkin: "2027-03-12", checkout: "2027-03-12" }, NOW), /after checkin/);
  assert.equal(cleanStayQuery({ city: "Rome", checkin: "2027-03-12", checkout: "2027-03-14" }, NOW).guests, 2);
});

/** A watch with a history, for the drop rules. */
const watch = (over: Partial<Watch> = {}): Watch => ({ id: "w", kind: "flight", query: { from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" }, paused: false, createdAt: NOW, pollsToday: 0, history: [{ at: NOW - 6 * 3600_000, ils: 2000 }], ...over });

test("watch budget: every N hours, at most 4 a day, not paused or over", () => {
  const w = watch({ lastPollAt: NOW - 5 * 3600_000 });
  assert.equal(isDue(w, NOW, 6), false);
  assert.equal(isDue(w, NOW, 4), true);
  assert.equal(isDue(watch({ lastPollAt: NOW - 7 * 3600_000 }), NOW, 6), true);
  assert.equal(isDue(watch({ lastPollAt: NOW - 7 * 3600_000, paused: true }), NOW, 6), false);
  assert.equal(isDue(watch({ lastPollAt: NOW - 3600_000 * 7, pollDay: "2026-11-28", pollsToday: MAX_POLLS_PER_DAY }), NOW, 1), false, "the daily budget is the cap even at 1 h");
  assert.equal(isDue(watch({ lastPollAt: NOW - 3600_000 * 7, pollDay: "2026-11-27", pollsToday: 4 }), NOW, 6), true, "a new day starts again");
  assert.equal(isDue(watch({ query: { from: "TLV", to: "FCO", depart: "2026-11-01", adults: 1, cabin: "economy" } }), NOW, 6), false, "the trip is over");
});

test("drop detection: 8 % or 150 shekels, not for a rise, under the limit counts, once a day", () => {
  const rule = { percent: 8, shekel: 150 };
  assert.equal(detectDrop(watch(), 1900, rule, NOW), undefined, "5 % and 100 shekels: no");
  assert.equal(detectDrop(watch(), 1840, rule, NOW)?.reason, "drop", "160 shekels");
  assert.equal(detectDrop(watch({ history: [{ at: 1, ils: 1000 }] }), 915, rule, NOW)?.reason, "drop", "8.5 %");
  assert.equal(detectDrop(watch({ history: [{ at: 1, ils: 1000 }] }), 930, rule, NOW), undefined, "7 %, 70 shekels");
  assert.equal(detectDrop(watch(), 2100, rule, NOW), undefined, "a rise");
  assert.equal(detectDrop(watch({ history: [] }), 100, rule, NOW), undefined, "nothing to compare with");
  assert.equal(detectDrop(watch({ history: [{ at: 1, ils: 1500 }], maxIls: 1450 }), 1440, rule, NOW)?.reason, "target", "went under the limit");
  assert.equal(detectDrop(watch({ lastAlertDay: "2026-11-28" }), 1000, rule, NOW), undefined, "already told today");
  assert.equal(detectDrop(watch({ lastAlertDay: "2026-11-27" }), 1000, rule, NOW)?.reason, "drop", "yesterday's alert does not block");
});

test("watches on disk: limits, history of 60, one phone alert a day, errors kept, pause/delete", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-watch-"));
  const file = join(dir, "w.json");
  let clock = NOW;
  let price: { ils: number; who: string } | { error: string } = { ils: 2000, who: "El Al LY" };
  const sent: string[] = [];
  const store = new TravelWatches(file, { now: () => clock, price: async () => price, notify: async (t, b) => void sent.push(`${t} | ${b}`), rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }) });
  const q = { from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" as const };
  const w = (await store.add("flight", q, 1500)) as Watch;
  assert.equal(await store.pollDue(), 1);
  assert.equal(await store.pollDue(), 0, "the wait is not over");
  clock += 6 * 3600_000;
  price = { ils: 1700, who: "Israir 6H" };
  await store.pollDue();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /TLV → FCO · 2027-03-12: ₪1,700 \| Down ₪300 \(was ₪2,000\) · Israir 6H/);
  clock += 6 * 3600_000;
  price = { ils: 1400, who: "Israir 6H" };
  await store.pollDue();
  assert.equal(sent.length, 1, "no second alert on the same day");
  clock += 24 * 3600_000;
  price = { error: "Amadeus: HTTP 500" };
  await store.pollDue();
  assert.equal((await store.all())[0]!.lastError, "Amadeus: HTTP 500");
  assert.equal((await store.all())[0]!.history.length, 3, "a failed look adds no price");
  // The history keeps the last 60.
  price = { ils: 1400, who: "x" };
  for (let i = 0; i < 70; i++) {
    clock += 7 * 3600_000;
    await store.pollDue();
  }
  const kept = (await store.all())[0]!;
  assert.equal(kept.history.length, MAX_HISTORY);
  assert.ok(kept.pollsToday <= MAX_POLLS_PER_DAY);
  // It survives a restart; pause and delete work.
  const again = new TravelWatches(file, { price: async () => price, notify: async () => undefined, rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }) });
  assert.equal((await again.all()).length, 1);
  assert.ok(await again.setPaused(w.id, true));
  assert.equal(((await again.all())[0] as Watch).paused, true);
  assert.ok(!JSON.stringify(JSON.parse(await readFile(file, "utf8"))).includes("secret"));
  assert.ok(await again.remove(w.id));
  assert.equal(await again.remove(w.id), false);
  // At most 10 at once.
  for (let i = 0; i < MAX_WATCHES; i++) assert.equal(typeof (await again.add("flight", q)), "object");
  assert.match((await again.add("flight", q)) as string, /Up to 10/);
});

test("tools: search and watch end to end with a fake network; no key says where to add one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-tools-"));
  const { http } = fakeHttp([["oauth2/token", () => ({ access_token: "t", expires_in: 1799 })], ["flight-offers", () => AMADEUS_OFFERS], ["GetExchangeRates", () => BOI]]);
  const sent: string[] = [];
  let s = settings();
  const t = buildTravel(dir, () => s, async (title) => void sent.push(title), http);
  const tools = travelTools(t);
  assert.deepEqual(tools.map((x) => x.spec.name), ["flight_prices", "stay_search", "tour_search", "travel_search_flights", "travel_search_stays", "travel_watch", "travel_watches", "trip_from_link", "travel_compare", "saved_places", "travel_best_option"]);
  const run = (name: string, input: Record<string, unknown>) => tools.find((x) => x.spec.name === name)!.run(input, { signal: new AbortController().signal } as never);
  const future = `${new Date().getFullYear() + 1}-03-12`;
  const out = (await run("travel_search_flights", { to: "FCO", depart: future })).output;
  assert.match(out, /^Flights TLV -> FCO/);
  assert.match(out, /El Al LY ★/);
  assert.match((await run("travel_search_flights", { to: "Rome", depart: future })).output, /^Error: to must be a 3-letter/);
  // Best option in the chat with only an airline key: the provider rows come as a flight-offers surface, so they rank.
  const later = `${new Date().getFullYear() + 1}-03-19`;
  const best = await run("travel_best_option", { destinations: ["fco"], dates: [{ depart: future }, { depart: later }] });
  assert.match(best.output, /^Best option of 2 trips/);
  assert.equal(best.surface?.kind, "travel-best");
  assert.match((await run("travel_best_option", { destinations: ["FCO"], dates: [{ depart: future }] })).output, /^Error: Pick 2 to 6 trips/);
  const w = (await run("travel_watch", { kind: "flight", to: "FCO", depart: future, max_price_ils: 1200 })).output;
  assert.match(w, /^Watching .* · flight · TLV → FCO/);
  assert.match((await run("travel_watches", {})).output, /under ₪1200/);
  s = settings({ amadeusKey: undefined, amadeusSecret: undefined });
  assert.match((await run("travel_search_flights", { to: "FCO", depart: future })).output, /^Flight search needs a free Travelpayouts key/);
  assert.equal((await run("travel_watch", { kind: "flight", to: "FCO", depart: future })).output, NO_KEY_TEXT);
  // travel_compare: the saved options side by side as the chat's compare card.
  assert.match((await run("travel_compare", {})).output, /^Error: save at least two/);
  const card = (name: string) => ({ kind: "flight", query: { from: "TLV", to: "FCO", depart: future }, card: { name, source: "google", price: 300, currency: "USD", ils: 1100, people: 1, out: { stops: 0 }, bags: true } });
  await t.saved.add(card("Wizz Air"));
  await t.saved.add(card("El Al"));
  const cmp = await run("travel_compare", {});
  assert.match(cmp.output, /Comparing 2 saved options/);
  assert.equal(cmp.surface?.kind, "travel-compare");
  assert.equal((cmp.surface?.data as { items: unknown[] }).items.length, 2);
});

test("tools: a flight watch works with only a Travelpayouts key; no price yet keeps it open; stays still need a provider", async () => {
  const future = `${new Date().getFullYear() + 1}-03-12`;
  const look = async (fares: unknown[]) => {
    const { http } = fakeHttp([
      ["prices_for_dates", () => ({ success: true, data: fares })],
      ["eurofxref", () => "<Cube time='2026-11-27'><Cube currency='USD' rate='1.0'/><Cube currency='ILS' rate='4.0'/></Cube>"],
    ]);
    const t = buildTravel(await mkdtemp(join(tmpdir(), "kesher-tp-")), () => settings({ amadeusKey: undefined, amadeusSecret: undefined, travelpayoutsToken: "tok12345" }), async () => undefined, http);
    const run = (name: string, input: Record<string, unknown>) => travelTools(t).find((x) => x.spec.name === name)!.run(input, { signal: new AbortController().signal } as never);
    assert.match((await run("travel_watch", { kind: "flight", to: "FCO", depart: future })).output, /^Watching .* · flight · TLV → FCO/);
    assert.equal((await run("travel_watch", { kind: "stay", city: "ROM", checkin: future, checkout: `${future.slice(0, 8)}15` })).output, NO_KEY_TEXT);
    // The first look runs on its own after the answer.
    for (let i = 0; i < 400; i++) {
      const w = (await t.watches.all())[0]!;
      if (w.history.length || w.lastError) return { watch: w, list: (await run("travel_watches", {})).output };
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("the watch was never looked at");
  };
  const priced = await look([{ origin: "TLV", destination: "FCO", departure_at: `${future}T08:00:00+02:00`, price: 150, airline: "XX", flight_number: "1", transfers: 0 }]);
  assert.equal(priced.watch.history[0]!.ils, 600);
  const none = await look([]);
  assert.match(none.list, /אין עדיין מחיר/);
  assert.doesNotMatch(none.list, /last problem|free key/);
  assert.equal(none.watch.expired ?? false, false);
});

test("tools: trip_from_link reads the article with the fake fetcher and the fake model", async () => {
  const html = `<html><body><p>Visit Kyoto, Japan on 2027-04-01. Stay at Grand Hotel ($120/night).</p></body></html>`;
  const { http } = fakeHttp([["example.com/trip", () => html]]);
  const dir = await mkdtemp(join(tmpdir(), "kesher-trip-"));
  const t = buildTravel(dir, () => settings(), async () => undefined, http);
  const ask = async () => JSON.stringify({ places: [{ name: "Kyoto", country: "Japan" }], dates: ["2027-04-01"], prices: [{ amount: 120, currency: "USD" }], order: ["Kyoto"], summary: "Kyoto." });
  const run = async (d: Parameters<typeof travelTools>[0], input: Record<string, unknown>) => travelTools(d).find((x) => x.spec.name === "trip_from_link")!.run(input, { signal: new AbortController().signal } as never);
  const r = await run({ ...t, http, ask: () => ask }, { url: "https://example.com/trip" });
  assert.match(r.output, /Read article: https:\/\/example\.com\/trip/);
  assert.match(r.output, /Places \(1\): Kyoto, Japan\./);
  assert.match(r.output, /2027-04-01/);
  assert.match(r.output, /120 USD/);
  // No model: the excerpt, and it says so.
  assert.match((await run({ ...t, http }, { url: "https://example.com/trip" })).output, /could not be extracted/);
  assert.match((await run({ ...t, http }, { url: "" })).output, /url is required/);
  assert.match((await run({ ...t, http }, { url: "file:///x" })).output, /^Error: Only http/);
});

test("providers: layovers (city and wait) and the checked bag come from the segments; unknown stays unknown", async () => {
  const seg = (dep: string, arr: string, lands: string) => ({ departure: { at: dep }, arrival: { at: arr, iataCode: lands }, carrierCode: "A3" });
  const am = fakeHttp([
    ["/v1/security/oauth2/token", () => ({ access_token: "tok", expires_in: 1799 })],
    ["/v2/shopping/flight-offers", () => ({ data: [
      { id: "1", validatingAirlineCodes: ["A3"], price: { currency: "EUR", grandTotal: "200" }, itineraries: [{ duration: "PT30H", segments: [seg("2027-03-12T06:00:00", "2027-03-12T08:00:00", "ATH"), seg("2027-03-13T10:30:00", "2027-03-13T12:00:00", "FCO")] }], travelerPricings: [{ fareDetailsBySegment: [{ includedCheckedBags: { quantity: 1 } }, { includedCheckedBags: { weight: 23 } }] }] },
      { id: "2", validatingAirlineCodes: ["A3"], price: { currency: "EUR", grandTotal: "150" }, itineraries: [{ segments: [seg("2027-03-12T06:00:00", "2027-03-12T08:00:00", "FCO")] }], travelerPricings: [{ fareDetailsBySegment: [{ includedCheckedBags: { quantity: 0 } }] }] },
      { id: "3", validatingAirlineCodes: ["A3"], price: { currency: "EUR", grandTotal: "120" }, itineraries: [{ segments: [seg("2027-03-12T06:00:00", "2027-03-12T08:00:00", "FCO")] }] },
    ] })],
  ]);
  const a = await amadeus({ key: "K", secret: "S", host: "test", http: am.http, now: () => NOW }).searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" });
  assert.deepEqual(a[0]!.out.layovers, [{ at: "ATH", minutes: 26 * 60 + 30 }]);
  assert.deepEqual(a.map((o) => o.checkedBags), [true, false, undefined]);
  assert.equal(a[1]!.out.layovers, undefined);
  const row = rowFromOffer(a[0]!);
  assert.equal(row.bags, true);
  assert.deepEqual(row.out.layovers, [{ at: "ATH", minutes: 1590 }]);
  const du = fakeHttp([["/air/offer_requests", () => ({ data: { offers: [
    { id: "o1", total_amount: "300", total_currency: "USD", owner: { iata_code: "W6" }, slices: [{ segments: [
      { departing_at: "2027-03-12T02:00:00", arriving_at: "2027-03-12T04:00:00", destination: { iata_code: "BUD" }, passengers: [{ baggages: [{ type: "checked", quantity: 1 }] }] },
      { departing_at: "2027-03-12T05:15:00", arriving_at: "2027-03-12T07:00:00", destination: { iata_code: "FCO" }, passengers: [{ baggages: [{ type: "carry_on", quantity: 1 }] }] },
    ] }] },
  ] } })]]);
  const d = await duffel({ token: "t", http: du.http }).searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" });
  assert.deepEqual(d[0]!.out.layovers, [{ at: "BUD", minutes: 75 }]);
  assert.equal(d[0]!.checkedBags, false, "a segment without a checked bag means not included");
});

test("watches: a scheduled tracking polls on its own schedule, stops after its last day, alerts at target and on its own drop share", async () => {
  const { TravelWatches, trackSchedule, nextLook } = await import("./watches.js");
  assert.deepEqual(trackSchedule("every 3 hours", 0), { when: "every 3 hours" });
  assert.ok("error" in trackSchedule("2030-01-01T09:00", 0), "a one-time date is not a tracking");
  assert.equal(nextLook("every 3 hours", 1000), 1000 + 3 * 3600_000);
  const dir = await mkdtemp(join(tmpdir(), "kesher-track-"));
  let now = Date.parse("2027-01-10T08:00:00Z");
  const prices = [1000, 950, 900];
  const alerts: string[] = [];
  const w = new TravelWatches(join(dir, "w.json"), { price: async () => ({ ils: prices.shift() ?? 900, who: "W6" }), notify: async (t) => void alerts.push(t), rule: () => ({ percent: 50, shekel: 5000, everyHours: 6 }), now: () => now });
  const q = { from: "TLV", to: "FCO", depart: "2027-03-10", adults: 1, cabin: "economy" as const };
  assert.match(String(await w.track({ kind: "flight", query: q, when: "daily 25:00" })), /not a time/);
  assert.match(String(await w.track({ kind: "flight", query: q, when: "every 2 hours", until: "2020-01-01" })), /last day/);
  const t = await w.track({ kind: "flight", query: q, when: "every 2 hours", until: "2027-01-11", maxIls: 1000, dropPercent: 5, title: "Wizz · TLV → FCO" });
  assert.ok(typeof t !== "string");
  assert.equal(await w.pollDue(), 1, "due at once");
  assert.deepEqual(alerts, ["Wizz · TLV → FCO: ₪1,000"], "already at the target on the first look");
  assert.equal(await w.pollDue(), 0, "not again before 2 hours");
  now += 2 * 3600_000;
  assert.equal(await w.pollDue(), 1);
  // 950 is a 5 % drop (its own share, not the global 50 %), but one alert a day.
  assert.equal(alerts.length, 1);
  const r = await w.reschedule(t.id, "daily 09:30", "");
  assert.ok(r && typeof r !== "string" && r.when === "daily 09:30");
  assert.equal((await w.all())[0]!.until, undefined);
  assert.equal(await w.reschedule("nope", "daily 09:30"), undefined);
  assert.equal(await w.runNow(t.id), true);
  assert.equal((await w.all())[0]!.history.length, 3, "run now looks at once");
  await w.reschedule(t.id, "every 1 hours", "2027-01-11");
  now = Date.parse("2027-01-12T10:00:00Z");
  assert.equal(await w.pollDue(), 0);
  assert.equal((await w.all())[0]!.expired, true, "its last day passed");
});

test("cleanFlightQuery: children by age (array or text), at most 9 travellers, one lap infant per adult", () => {
  const base = { from: "TLV", to: "FCO", depart: "2099-03-10", adults: 2 };
  assert.deepEqual(cleanFlightQuery({ ...base, child_ages: [8, 1] }, "TLV").childAges, [8, 1]);
  assert.deepEqual(cleanFlightQuery({ ...base, child_ages: "12, 0" }, "TLV").childAges, [12, 0]);
  assert.equal("childAges" in cleanFlightQuery({ ...base, child_ages: [] }, "TLV"), false);
  assert.throws(() => cleanFlightQuery({ ...base, child_ages: [18] }, "TLV"), /0-17/);
  assert.throws(() => cleanFlightQuery({ ...base, child_ages: [1.5] }, "TLV"), /0-17/);
  assert.throws(() => cleanFlightQuery({ ...base, child_ages: [0, 1, 1] }, "TLV"), /infant/);
  assert.throws(() => cleanFlightQuery({ ...base, adults: 8, child_ages: [5, 6] }, "TLV"), /9 travellers/);
});

test("passengers: the header text and the seats that pay (a lap infant does not)", () => {
  assert.equal(passengersText({ adults: 1 }), "1 adult");
  assert.equal(passengersText({ adults: 2, childAges: [8] }), "2 adults, 1 child (8)");
  assert.equal(seatedTravellers({ adults: 2, childAges: [8, 1] }), 3);
});
