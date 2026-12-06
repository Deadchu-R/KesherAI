import { test } from "node:test";
import assert from "node:assert/strict";
import { EcbRates } from "./flights.js";
import { distanceIn, moneyIn, onSite, pageLinks, ratingIn, toNumber, type PageRead, type PrivateReader } from "./site-read.js";
import { cleanStaySearch, currentPrice, extractStays, isReadSite, moreStayLinks, rankStays, StaySearchService, stayLinks, stayUrl, type StayCard } from "./stays.js";
import { cleanTourSearch, durationIn, extractTours, rankTours, starsIn, TourSearchService, tourLinks, tourUrl } from "./tours.js";
import { staysSearchText, toursSearchText, travelTools } from "./tools.js";
import type { HttpFetch } from "./types.js";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const noHttp: HttpFetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }) as never;
const rates = () => new EcbRates(noHttp);

/** A tiny synthetic Booking-like page: three stays, an old price crossed out before the current one, a foreign link, a help link. */
const BOOKING: PageRead = {
  url: "https://www.booking.com/searchresults.html",
  title: "x",
  text: ["Hotel Alpha", "350 m from Colosseum", "Scored 8.9", "8.9", "Fabulous", "2,310 reviews", "5 nights, 2 adults", "US$700", "US$590", "+US$20 taxes and fees", "Free cancellation", "Hostel Beta Corner", "1.4 km from Colosseum", "8.1", "1,204 reviews", "Bed in 6-bed mixed dorm", "US$145", "No free cancellation", "Apartment Gamma Loft", "3.2 km from Colosseum", "US$450"].join("\n"),
  elements: [
    '1: link "Hotel Alpha" → https://www.booking.com/hotel/it/alpha.html?aid=1&sid=zzz',
    '2: link "Hostel Beta Corner" → https://www.booking.com/hotel/it/beta.html?label=x#map',
    '3: link "Apartment Gamma Loft" → https://www.booking.com/hotel/it/gamma.html',
    '4: link "Hotel Evil" → https://evil.example/hotel/it/evil.html',
    '5: link "See availability" → https://www.booking.com/hotel/it/alpha.html',
    '6: link "Help and support" → https://www.booking.com/content/help.html',
    '7: button "Sort"',
  ],
};

const HW: PageRead = {
  url: "https://www.hostelworld.com/s",
  title: "x",
  text: ["Monti Backpackers", "Hostel", "9.2", "Superb", "(3,870 reviews)", "0.9 km from city centre", "Dorm", "$29", "Private room", "$64"].join("\n"),
  elements: ['1: link "Monti Backpackers" → https://www.hostelworld.com/hostels/Rome/Monti-Backpackers/12345?from=2026-12-01'],
};

const q = cleanStaySearch({ city: "Rome", near: "Colosseum", checkin: "2026-12-10", checkout: "2026-12-15", guests: 2 }, NOW);

test("cleanStaySearch: defaults, dates, limits and bad input", () => {
  assert.deepEqual(q, { city: "Rome", near: "Colosseum", checkin: "2026-12-10", checkout: "2026-12-15", nights: 5, guests: 2, type: "any" });
  const w = cleanStaySearch({ city: " Rome\n", area: "Trastevere", checkin: "2026-12-10", checkout: "2026-12-11", type: "hostel", maxPrice: "40", currency2: "nis" }, NOW);
  assert.equal(w.city, "Rome");
  assert.equal(w.guests, 2);
  assert.equal(w.maxPrice, 40);
  assert.equal(w.currency2, "ILS");
  for (const bad of [{ city: "" }, { city: "R", checkin: "2026-02-30", checkout: "2026-03-02" }, { city: "R", checkin: "2026-11-01", checkout: "2026-11-03" }, { city: "R", checkin: "2026-12-10", checkout: "2026-12-10" }, { city: "R", checkin: "2026-12-10", checkout: "2027-03-10" }, { city: "R", checkin: "2026-12-10", checkout: "2026-12-12", guests: 12 }, { city: "R", checkin: "2026-12-10", checkout: "2026-12-12", type: "castle" }, { city: "R", checkin: "2026-12-10", checkout: "2026-12-12", maxPrice: -3 }]) {
    assert.throws(() => cleanStaySearch(bad, NOW), /./);
  }
});

test("stayLinks: every parameter reaches Booking and Hostelworld; hotels get no Hostelworld link", () => {
  const [b, h] = stayLinks({ ...q, type: "any", maxPrice: 90 });
  const bu = new URL(b!.url);
  assert.equal(bu.origin + bu.pathname, "https://www.booking.com/searchresults.html");
  assert.equal(bu.searchParams.get("ss"), "Colosseum, Rome");
  assert.equal(bu.searchParams.get("checkin"), "2026-12-10");
  assert.equal(bu.searchParams.get("checkout"), "2026-12-15");
  assert.equal(bu.searchParams.get("group_adults"), "2");
  assert.equal(bu.searchParams.get("selected_currency"), "USD");
  assert.equal(bu.searchParams.get("order"), "distance_from_search");
  assert.equal(bu.searchParams.get("nflt"), "price=USD-min-90-1");
  const hu = new URL(h!.url);
  assert.equal(hu.origin + hu.pathname, "https://www.hostelworld.com/s");
  assert.equal(hu.searchParams.get("q"), "Rome");
  assert.equal(hu.searchParams.get("from"), "2026-12-10");
  assert.equal(hu.searchParams.get("to"), "2026-12-15");
  assert.equal(hu.searchParams.get("guests"), "2");
  const hotel = stayLinks({ ...q, near: undefined, type: "hotel" });
  assert.deepEqual(hotel.map((l) => l.site), ["booking", "agoda", "hotels"]);
  assert.equal(new URL(hotel[0]!.url).searchParams.get("order"), "price");
  assert.equal(new URL(hotel[0]!.url).searchParams.get("nflt"), "ht_id=204");
  assert.equal(new URL(stayLinks({ ...q, type: "hostel" })[0]!.url).searchParams.get("nflt"), "ht_id=203");
  assert.equal(new URL(stayLinks({ ...q, type: "apartment" })[0]!.url).searchParams.get("nflt"), "ht_id=201");
});

test("stayLinks: Airbnb, Agoda and Hotels.com links carry the place, dates and guests, by type of stay", () => {
  const sites = (type: "hotel" | "hostel" | "apartment" | "any") => stayLinks({ ...q, type }).map((l) => l.site);
  assert.deepEqual(sites("any"), ["booking", "hostelworld", "airbnb", "agoda", "hotels"]);
  assert.deepEqual(sites("hostel"), ["booking", "hostelworld"]);
  assert.deepEqual(sites("apartment"), ["booking", "airbnb", "agoda"]);
  const [a, g, h] = moreStayLinks({ ...q, type: "any", maxPrice: 90 }).map((l) => new URL(l.url));
  assert.equal(a!.hostname, "www.airbnb.com");
  assert.match(a!.pathname, /^\/s\/.+\/homes$/);
  assert.equal(a!.searchParams.get("checkin"), q.checkin);
  assert.equal(a!.searchParams.get("adults"), "2");
  assert.equal(a!.searchParams.get("price_max"), "90");
  assert.equal(new URL(moreStayLinks({ ...q, type: "apartment" })[0]!.url).searchParams.get("room_types[]"), "Entire home/apt");
  assert.equal(g!.hostname, "www.agoda.com");
  assert.equal(g!.searchParams.get("checkOut"), q.checkout);
  assert.equal(g!.searchParams.get("los"), String(q.nights));
  assert.equal(h!.hostname, "www.hotels.com");
  assert.equal(h!.searchParams.get("startDate"), q.checkin);
  assert.equal(h!.searchParams.get("adults"), "2");
  assert.equal(isReadSite("booking"), true);
  assert.equal(isReadSite("airbnb"), false);
});

test("site-read parsers: numbers, money, rating, distance, links, hosts", () => {
  assert.equal(toNumber("1,234.50"), 1234.5);
  assert.equal(toNumber("1.234,50"), 1234.5);
  assert.equal(toNumber("1,234"), 1234);
  assert.equal(toNumber("12,5"), 12.5);
  assert.deepEqual(moneyIn("From US$1,058 per person"), [{ amount: 1058, currency: "USD" }]);
  assert.deepEqual(moneyIn("118 €"), [{ amount: 118, currency: "EUR" }]);
  assert.deepEqual(moneyIn("no price here 5 nights"), []);
  assert.equal(ratingIn("Scored 8.9"), 8.9);
  assert.equal(ratingIn("8,6"), 8.6);
  assert.equal(ratingIn("4.5 out of 5"), 9);
  assert.equal(ratingIn("2,310 reviews"), undefined);
  assert.equal(distanceIn("350 m from Colosseum"), 350);
  assert.equal(distanceIn("1.4 km from centre"), 1400);
  assert.equal(distanceIn("5 nights"), undefined);
  assert.equal(pageLinks(BOOKING).length, 6);
  assert.equal(onSite("https://www.booking.com/x", ["booking.com"]), "https://www.booking.com/x");
  assert.equal(onSite("http://www.booking.com/x", ["booking.com"]), undefined);
  assert.equal(onSite("https://booking.com.evil.example/x", ["booking.com"]), undefined);
  assert.equal(onSite("https://user:pw@www.booking.com/x", ["booking.com"]), undefined);
});

test("extractStays (Booking page): name, total and per night, rating, distance, cancellation, link without tracking", () => {
  const cards = extractStays("booking", BOOKING, q);
  assert.deepEqual(cards.map((c) => c.name), ["Hotel Alpha", "Hostel Beta Corner", "Apartment Gamma Loft"]);
  const [a, b, c] = cards as [StayCard, StayCard, StayCard];
  assert.equal(a.kind, "hotel");
  assert.equal(a.total, 590);
  assert.equal(a.perNight, 118);
  assert.equal(a.rating, 8.9);
  assert.equal(a.reviews, 2310);
  assert.equal(a.distanceM, 350);
  assert.equal(a.freeCancel, true);
  const u = new URL(a.url);
  assert.equal(u.origin + u.pathname, "https://www.booking.com/hotel/it/alpha.html");
  assert.deepEqual([...u.searchParams.keys()].sort(), ["checkin", "checkout", "group_adults", "selected_currency"]);
  assert.equal(b.kind, "hostel");
  assert.equal(b.room, "dorm");
  assert.equal(b.perNight, 29);
  assert.equal(b.freeCancel, false);
  assert.equal(c.kind, "apartment");
  assert.equal(c.distanceM, 3200);
  assert.equal(c.freeCancel, undefined);
});

test("extractStays (Hostelworld page): the price is per night; dorm and private are told apart", () => {
  const [h] = extractStays("hostelworld", HW, q);
  assert.equal(h!.kind, "hostel");
  assert.equal(h!.perNight, 29);
  assert.equal(h!.total, 145);
  assert.equal(h!.rating, 9.2);
  assert.equal(h!.reviews, 3870);
  assert.equal(h!.distanceM, 900);
  assert.equal(h!.room, "dorm");
  assert.equal(extractStays("booking", { ...HW }, q).length, 0, "a Hostelworld page read as Booking finds no Booking stays");
  assert.equal(stayUrl("booking", "https://www.booking.com/hotel/it/a.html#x", q)?.includes("#"), false);
  assert.equal(stayUrl("hostelworld", "https://www.hostelworld.com/about", q), undefined);
});

test("currentPrice: the current price follows a crossed-out one; taxes lines do not count", () => {
  assert.deepEqual(currentPrice(["x", "US$140", "US$118", "+US$20 taxes"]), { amount: 118, currency: "USD" });
  assert.deepEqual(currentPrice(["US$140 US$118"]), { amount: 118, currency: "USD" });
  assert.equal(currentPrice(["no price"]), undefined);
});

test("rankStays: cheapest by default, nearest with a named place, the price limit and type filter, picks", () => {
  const mk = (id: string, perNight: number | undefined, distanceM: number | undefined, kind: StayCard["kind"] = "hotel"): StayCard => ({ id, site: "booking", name: id, kind, room: "unknown", perNight, distanceM, url: "https://www.booking.com/hotel/it/x.html" });
  const cards = [mk("far-cheap", 29, 3200, "hostel"), mk("near", 118, 350), mk("mid", 52, 1400, "hostel"), mk("noprice", undefined, 100), mk("dear", 400, 200)];
  const cheap = rankStays(cards, { type: "any" });
  assert.deepEqual(cheap.stays.map((s) => s.id), ["far-cheap", "mid", "near", "dear", "noprice"]);
  assert.equal(cheap.stays[cheap.picks.cheap!]!.id, "far-cheap");
  assert.equal(cheap.stays[cheap.picks.near!]!.id, "dear");
  const near = rankStays(cards, { near: "Colosseum", type: "any", maxPrice: 150 });
  assert.deepEqual(near.stays.map((s) => s.id), ["noprice", "near", "mid", "far-cheap"]);
  assert.equal(near.stays[near.picks.balanced!]!.id, "mid");
  assert.deepEqual(rankStays(cards, { type: "hostel" }).stays.map((s) => s.id), ["far-cheap", "mid"]);
});

/** A reader that serves fixtures by host and counts its reads. */
function reader(pages: Record<string, PageRead | undefined>): { read: PrivateReader; reads: string[] } {
  const reads: string[] = [];
  return { reads, read: async (url) => (reads.push(url), pages[new URL(url).hostname]) };
}

test("StaySearchService: reads each site once, ranks, caches for 10 minutes; links only without a reader or when blocked", async () => {
  const r = reader({ "www.booking.com": BOOKING, "www.hostelworld.com": HW });
  let t = NOW;
  const logs: string[] = [];
  const svc = new StaySearchService({ reader: () => r.read, rates: rates(), now: () => t, log: (h, ok, n) => logs.push(`${h} ${ok} ${n}`) });
  const res = await svc.search(q);
  assert.equal(r.reads.length, 2, "only Booking and Hostelworld are read; Airbnb, Agoda and Hotels.com are links");
  assert.equal(res.read, true);
  assert.equal(res.links.length, 5);
  assert.equal(res.stays[0]!.distanceM, 350, "ranked by distance from the named place");
  assert.equal(res.stays.length, 4);
  assert.match(logs[0]!, /www\.booking\.com true 3 stays/);
  await svc.search(q);
  assert.equal(r.reads.length, 2, "the same pages are not read again within 10 minutes");
  t += 11 * 60_000;
  await svc.search(q);
  assert.equal(r.reads.length, 4);

  const none = await new StaySearchService({ rates: rates(), now: () => NOW }).search(q);
  assert.equal(none.read, false);
  assert.equal(none.readNote, "no-browser");
  assert.equal(none.links.length, 5);
  assert.deepEqual(none.stays, []);
  const blocked = await new StaySearchService({ reader: () => reader({}).read, rates: rates(), now: () => NOW }).search(q);
  assert.equal(blocked.readNote, "blocked");
  assert.equal(blocked.links.length, 5);
  const boom = await new StaySearchService({ reader: () => async () => { throw new Error("tab crashed"); }, rates: rates(), now: () => NOW }).search(q);
  assert.equal(boom.readNote, "error");
});

test("StaySearchService: a foreign-currency price is converted with the ECB rate, and dropped when there is none", async () => {
  const eur: PageRead = { ...BOOKING, text: "Hotel Alpha\n5 nights\n€ 500", elements: [BOOKING.elements[0]!] };
  const ecb = new EcbRates(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "<Cube time='2026-11-28'><Cube currency='USD' rate='1.25'/><Cube currency='EUR' rate='1'/><Cube currency='ILS' rate='4'/></Cube>" }) as never, undefined, () => NOW);
  const withRate = await new StaySearchService({ reader: () => reader({ "www.booking.com": eur }).read, rates: ecb, now: () => NOW }).search({ ...q, type: "hotel", currency2: "ILS" });
  assert.equal(withRate.stays[0]!.total, 625);
  assert.equal(withRate.stays[0]!.perNight, 125);
  assert.equal(withRate.second?.currency, "ILS");
  assert.ok(Math.abs(withRate.second!.rate - 3.2) < 1e-9);
  const noRate = await new StaySearchService({ reader: () => reader({ "www.booking.com": eur }).read, rates: rates(), now: () => NOW }).search({ ...q, type: "hotel" });
  assert.equal(noRate.stays[0]!.perNight, undefined);
  assert.equal(noRate.read, true);
});

const GYG: PageRead = {
  url: "https://www.getyourguide.com/s/",
  title: "x",
  text: ["Colosseum, Forum and Palatine guided tour", "4.7", "(18,420 reviews)", "Duration: 3 hours", "Meeting point: near Colosseo metro", "Free cancellation up to 24 hours before", "From", "$65", "$58", "per person", "Vatican fast entry", "4.5 out of 5", "2.5 hours", "No free cancellation", "From $49 per person"].join("\n"),
  elements: [
    '1: link "Colosseum, Forum and Palatine guided tour" → https://www.getyourguide.com/rome-l33/colosseum-forum-guided-tour-t12345/?partner=x',
    '2: link "Vatican fast entry" → https://www.getyourguide.com/rome-l33/vatican-fast-entry-t777/',
    '3: link "Rome" → https://www.getyourguide.com/rome-l33/',
    '4: link "Fake tour" → https://evil.example/x-t1/',
  ],
};

test("cleanTourSearch and tourLinks: parameters, interests, places", () => {
  const { query, places } = cleanTourSearch({ city: "Rome", date: "2026-12-12", interests: ["food", "history"], maxPrice: 80, places: [{ name: "Trevi Fountain", free: true, note: "early" }, "Pantheon", { note: "no name" }] }, NOW);
  assert.deepEqual(query, { city: "Rome", date: "2026-12-12", interests: ["food", "history"], maxPrice: 80 });
  assert.deepEqual(places, [{ name: "Trevi Fountain", note: "early", free: true }, { name: "Pantheon" }]);
  const [g, v] = tourLinks(query);
  const gu = new URL(g!.url);
  assert.equal(gu.origin + gu.pathname, "https://www.getyourguide.com/s/");
  assert.equal(gu.searchParams.get("q"), "food history Rome");
  assert.equal(gu.searchParams.get("date_from"), "2026-12-12");
  const vu = new URL(v!.url);
  assert.equal(vu.origin + vu.pathname, "https://www.viator.com/searchResults/all");
  assert.equal(vu.searchParams.get("text"), "food history Rome");
  assert.equal(vu.searchParams.get("startDate"), "2026-12-12");
  assert.equal(tourLinks({ city: "Rome", interests: [] })[0]!.url.includes("date_from"), false);
  assert.throws(() => cleanTourSearch({ city: "Rome", date: "2020-01-01" }, NOW), /past/);
  assert.throws(() => cleanTourSearch({ date: "2026-12-12" }, NOW), /city/);
});

test("extractTours: price, stars, duration, meeting point, cancellation; own-site tour pages only", () => {
  const cards = extractTours("getyourguide", GYG);
  assert.equal(cards.length, 2);
  const [a, b] = cards as [(typeof cards)[number], (typeof cards)[number]];
  assert.equal(a.price, 58);
  assert.equal(a.rating, 4.7);
  assert.equal(a.reviews, 18420);
  assert.equal(a.durationH, 3);
  assert.equal(a.meeting, "near Colosseo metro");
  assert.equal(a.freeCancel, true);
  assert.equal(a.url, "https://www.getyourguide.com/rome-l33/colosseum-forum-guided-tour-t12345/");
  assert.equal(b.price, 49);
  assert.equal(b.rating, 4.5);
  assert.equal(b.durationH, 2.5);
  assert.equal(b.freeCancel, false);
  assert.equal(tourUrl("viator", "https://www.viator.com/tours/Rome/Food-tour/d511-12345P3?x=1"), "https://www.viator.com/tours/Rome/Food-tour/d511-12345P3");
  assert.equal(tourUrl("viator", "https://www.getyourguide.com/rome-l33/x-t1/"), undefined);
  assert.equal(durationIn("90 minutes"), 1.5);
  assert.equal(durationIn("3 שעות"), 3);
  assert.equal(starsIn("4,8"), 4.8);
  assert.equal(starsIn("4.7 stars from many"), undefined);
});

test("rankTours and TourSearchService: cheapest first, limit, links only without a reader, places kept", async () => {
  assert.deepEqual(rankTours([{ id: "a", site: "viator", name: "a", price: 90, url: "u" }, { id: "b", site: "viator", name: "b", price: 40, url: "u" }, { id: "c", site: "viator", name: "c", url: "u" }], { maxPrice: 60 }).map((t) => t.id), ["b", "c"]);
  const r = reader({ "www.getyourguide.com": GYG, "www.viator.com": undefined });
  const svc = new TourSearchService({ reader: () => r.read, rates: rates(), now: () => NOW });
  const res = await svc.search({ city: "Rome", interests: [] }, [{ name: "Pantheon", free: true }]);
  assert.equal(res.read, true);
  assert.deepEqual(res.tours.map((t) => t.price), [49, 58]);
  assert.equal(res.places.length, 1);
  assert.equal(r.reads.length, 2);
  const none = await new TourSearchService({ rates: rates(), now: () => NOW }).search({ city: "Rome", interests: [] }, []);
  assert.equal(none.read, false);
  assert.equal(none.readNote, "no-browser");
  assert.equal(none.links.length, 2);
});

test("tools: stay_search and tour_search return surface data and a summary; bad input says what to fix; absent without their services", async () => {
  const stays = new StaySearchService({ reader: () => reader({ "www.booking.com": BOOKING, "www.hostelworld.com": HW }).read, rates: rates() });
  const tours = new TourSearchService({ reader: () => undefined, rates: rates() });
  const tools = travelTools({ service: {} as never, watches: {} as never, stays, tours });
  assert.deepEqual(tools.map((x) => x.spec.name).slice(0, 2), ["stay_search", "tour_search"]);
  const run = (name: string, input: Record<string, unknown>) => tools.find((x) => x.spec.name === name)!.run(input, { signal: new AbortController().signal } as never);
  const year = new Date().getFullYear() + 1;
  const s = await run("stay_search", { city: "Rome", near: "Colosseum", checkin: `${year}-03-10`, checkout: `${year}-03-15` });
  assert.equal((s.surface as { kind: string }).kind, "stays");
  assert.match(s.output, /^Stays in Rome near Colosseum/);
  assert.match(s.output, /never book or pay/);
  assert.match((await run("stay_search", { city: "Rome", checkin: "soon", checkout: "later" })).output, /^Error: checkin must be a date/);
  const t = await run("tour_search", { city: "Rome", places: [{ name: "Pantheon", free: true }] });
  assert.equal((t.surface as { kind: string }).kind, "tours");
  assert.match(t.output, /private browser is not available/);
  assert.match(t.output, /Pantheon \(free\)/);
  assert.equal(travelTools({ service: {} as never, watches: {} as never }).some((x) => /^(stay|tour)_search$/.test(x.spec.name)), false);
  assert.match(staysSearchText({ query: q, links: [], stays: [], picks: {}, read: false, readNote: "blocked", fetchedAt: 0 }), /robot check/);
  assert.match(toursSearchText({ query: { city: "Rome", interests: [] }, links: [], tours: [], places: [], read: false, readNote: "empty", fetchedAt: 0 }), /No tours could be read/);
});
