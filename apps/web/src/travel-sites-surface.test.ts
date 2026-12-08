import assert from "node:assert/strict";
import { test } from "node:test";
import { NEAR_M, distanceLabel, filterStays, lowestNight, parseStaysData, safeSiteUrl, staysFromResult, type StayCardData } from "./stays-surface";
import { durationParts, filterTours, mapsUrl, parseToursData, toursFromResult, type TourCardData } from "./tours-surface";

const stay = (id: string, p: Partial<StayCardData> = {}): StayCardData => ({ id, site: "booking", name: id, kind: "hotel", room: "unknown", url: "https://www.booking.com/hotel/it/a.html", ...p });
const data = {
  query: { city: "Rome", near: "Colosseum", checkin: "2026-12-10", checkout: "2026-12-15", nights: 5, guests: 2, type: "any" },
  links: [{ site: "booking", url: "https://www.booking.com/searchresults.html?ss=Rome" }, { site: "booking", url: "https://evil.example/x" }, { site: "airbnb", url: "https://www.airbnb.com/s/Rome/homes" }, { site: "agoda", url: "https://www.booking.com/x" }],
  stays: [stay("a", { perNight: 118, rating: 8.9, distanceM: 350, freeCancel: true }), stay("b", { site: "hostelworld", url: "https://www.hostelworld.com/hostels/Rome/B/1", perNight: 29, room: "dorm", rating: 8.1, distanceM: 3200, freeCancel: false }), stay("evil", { url: "https://evil.example/hotel/x.html" }), stay("c", { perNight: 52, rating: 9.2, distanceM: 1400 })],
  picks: { near: 0, cheap: 1, balanced: 99 },
  read: true,
  readNote: "",
  second: { currency: "ILS", rate: 3.6, date: "2026-11-28", stale: false },
  fetchedAt: 5,
};

test("parseStaysData: only cards and links on the right site, picks inside the list, second currency checked", () => {
  const d = parseStaysData(JSON.parse(JSON.stringify(data)))!;
  assert.deepEqual(d.stays.map((s) => s.id), ["a", "b", "c"]);
  assert.deepEqual(d.links.map((l) => l.site), ["booking", "airbnb"]);
  assert.deepEqual(d.picks, { near: 0, cheap: 1 });
  assert.equal(d.second?.currency, "ILS");
  assert.equal(parseStaysData({ query: { city: "R" } }), undefined);
  assert.equal(parseStaysData("x"), undefined);
  assert.equal(parseStaysData({ ...data, query: { ...data.query, checkin: "soon" } }), undefined);
});

test("safeSiteUrl: https on the site or its sub-domain only", () => {
  assert.ok(safeSiteUrl("https://www.booking.com/x", "booking"));
  assert.equal(safeSiteUrl("https://www.booking.com/x", "hostelworld"), undefined);
  assert.equal(safeSiteUrl("http://www.booking.com/x", "booking"), undefined);
  assert.equal(safeSiteUrl("https://notbooking.com/x", "booking"), undefined);
  assert.equal(safeSiteUrl("javascript:alert(1)", "booking"), undefined);
  assert.ok(safeSiteUrl("https://www.getyourguide.com/rome-l33/x-t1/", "getyourguide"));
});

test("staysFromResult: only a successful stay_search step with stays data makes the item", () => {
  const ok = staysFromResult("stay_search", true, { surface: { kind: "stays", data } });
  assert.equal(ok?.kind, "stays");
  assert.equal(JSON.parse(ok!.data).stays.length, 3);
  assert.equal(staysFromResult("stay_search", false, { surface: { kind: "stays", data } }), undefined);
  assert.equal(staysFromResult("flight_prices", true, { surface: { kind: "stays", data } }), undefined);
  assert.equal(staysFromResult("stay_search", true, { surface: { kind: "flight-prices", data } }), undefined);
  assert.equal(staysFromResult("stay_search", true), undefined);
});

test("filterStays: price, rating, private / dorm, free cancellation, near", () => {
  const s = parseStaysData(data)!.stays;
  const all = { room: "all", freeCancel: false, nearOnly: false } as const;
  assert.equal(filterStays(s, all).length, 3);
  assert.deepEqual(filterStays(s, { ...all, maxPrice: 60 }).map((x) => x.id), ["b", "c"]);
  assert.deepEqual(filterStays(s, { ...all, minRating: 9 }).map((x) => x.id), ["c"]);
  assert.deepEqual(filterStays(s, { ...all, room: "dorm" }).map((x) => x.id), ["b"]);
  assert.deepEqual(filterStays(s, { ...all, freeCancel: true }).map((x) => x.id), ["a"]);
  assert.deepEqual(filterStays(s, { ...all, nearOnly: true }).map((x) => x.id), ["a", "c"]);
  assert.ok(NEAR_M >= 1400);
  assert.equal(lowestNight(s), 29);
  assert.equal(lowestNight([]), undefined);
  assert.equal(distanceLabel(350), "350 m");
  assert.equal(distanceLabel(1449), "1.4 km");
});

const tour = (id: string, p: Partial<TourCardData> = {}): TourCardData => ({ id, site: "getyourguide", name: id, url: "https://www.getyourguide.com/rome-l33/x-t1/", ...p });
const tours = {
  query: { city: "Rome", interests: ["food"] },
  links: [{ site: "viator", url: "https://www.viator.com/searchResults/all?text=Rome" }],
  tours: [tour("a", { price: 58, durationH: 3, freeCancel: true }), tour("b", { price: 49, durationH: 2.5, freeCancel: false }), tour("evil", { url: "https://evil.example/x-t1/" }), tour("c", { price: 90, durationH: 6 })],
  places: [{ name: "Pantheon", free: true }, { name: "" }, { name: "Trevi", note: "early" }],
  read: false,
  readNote: "no-browser",
  fetchedAt: 1,
};

test("parseToursData, toursFromResult, filterTours, mapsUrl, durationParts", () => {
  const d = parseToursData(JSON.parse(JSON.stringify(tours)))!;
  assert.deepEqual(d.tours.map((t) => t.id), ["a", "b", "c"]);
  assert.deepEqual(d.places.map((p) => p.name), ["Pantheon", "Trevi"]);
  assert.equal(d.readNote, "no-browser");
  assert.equal(parseToursData({ query: {} }), undefined);
  assert.equal(toursFromResult("tour_search", true, { surface: { kind: "tours", data: tours } })?.kind, "tours");
  assert.equal(toursFromResult("tour_search", false, { surface: { kind: "tours", data: tours } }), undefined);
  assert.equal(toursFromResult("stay_search", true, { surface: { kind: "tours", data: tours } }), undefined);
  assert.deepEqual(filterTours(d.tours, { freeCancel: false, maxPrice: 60 }).map((t) => t.id), ["a", "b"]);
  assert.deepEqual(filterTours(d.tours, { freeCancel: true }).map((t) => t.id), ["a"]);
  assert.deepEqual(filterTours(d.tours, { freeCancel: false, maxHours: 3 }).map((t) => t.id), ["a", "b"]);
  const m = new URL(mapsUrl("Trevi Fountain", "Rome"));
  assert.equal(m.origin + m.pathname, "https://www.google.com/maps/search/");
  assert.equal(m.searchParams.get("query"), "Trevi Fountain, Rome");
  assert.deepEqual(durationParts(0.75), { n: 45, minutes: true });
  assert.deepEqual(durationParts(2.5), { n: 2.5, minutes: false });
});

test("stayMap: price against distance, tidy axis ends, stays with no price or distance left out and counted", async () => {
  const { stayMap } = await import("./stays-surface");
  const m = stayMap([stay("a", { perNight: 118, distanceM: 350 }), stay("b", { perNight: 29, distanceM: 3200 }), stay("c", { perNight: 52 }), stay("d", { distanceM: 10 })]);
  assert.equal(m.maxM, 5000);
  assert.equal(m.maxUsd, 200);
  assert.deepEqual(m.points.map((p) => p.id), ["a", "b"]);
  assert.ok(Math.abs(m.points[0]!.x - 0.07) < 1e-9 && Math.abs(m.points[1]!.y - 0.145) < 1e-9);
  assert.equal(m.skipped, 2);
  const none = stayMap([]);
  assert.deepEqual([none.points.length, none.maxM, none.maxUsd, none.skipped], [0, 1, 1, 0]);
});
