/** R163: what the stay search's parts answer, recorded for the Rust port. Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanStaySearch, extractStays, rankStays, stayLinks, type StayCard, type StaySite } from "./travel/stays.js";

const now = Date.parse("2027-01-10T12:00:00Z");
const base = { city: "Rome", checkin: "2027-02-01", checkout: "2027-02-04" };
const raws: Array<Record<string, unknown>> = [
  {},
  base,
  { ...base, area: " Trastevere ", near: "the old (fountain) & co", guests: "3", type: "hotel", maxPrice: "120.6", currency2: "nis" },
  { ...base, type: "apartment", maxPrice: 80 },
  { ...base, type: "hostel", currency2: "usd" },
  { ...base, checkin: "2027-02-30" },
  { ...base, checkin: "2027-01-09" },
  { ...base, checkout: "2027-02-01" },
  { ...base, checkout: "2027-05-01" },
  { ...base, guests: 2.5 },
  { ...base, guests: null },
  { ...base, type: "tent" },
  { ...base, maxPrice: -1 },
  { ...base, currency2: "euro" },
];
const q = cleanStaySearch(base, now);
const page = {
  url: "",
  title: "",
  elements: [
    '1: link "Old  Town Hotel" → https://www.booking.com/hotel/it/old-town.html?aid=1#x',
    '2: link "See availability" → https://www.booking.com/hotel/it/other.html',
    '3: link "Old Town Hotel again" → https://www.booking.com/hotel/it/old-town.html?aid=2',
    '4: link "Fountain Apartment" → https://www.booking.com/hotel/it/fountain.html',
    '5: link "Sleep Dorm" → https://www.booking.com/hotel/it/sleep.html',
    '6: link "Elsewhere" → https://evil.test/hotel/it/x.html',
    '7: link "Back Pack" → https://www.hostelworld.com/hostels/p/123/back-pack/?x=1',
  ],
  text: "Old Town Hotel\n8.4\n1,200 reviews\n0.4 km from centre\nFree cancellation\n$ 300\n$ 240\nPrivate room\nFountain Apartment\n€ 90 per night\n1.5 km from centre\nSleep Dorm\nUS$ 30 per night\n300 m away\nNon-refundable\nBack Pack\n£ 20\n2 km from centre",
};
const order = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
const card = (name: string, perNight?: number, distanceM?: number, rating?: number, kind: StayCard["kind"] = "hotel"): StayCard => ({ id: name, site: "booking", name, kind, room: "unknown", url: "", ...(perNight !== undefined ? { perNight } : {}), ...(distanceM !== undefined ? { distanceM } : {}), ...(rating !== undefined ? { rating } : {}) });
const cards = [card("a", 100, 100, 7), card("b", 50, 900), card("c", 70, 300, 9), card("d", 70, 300, 9.5), card("e", undefined, 50), card("f", 60), card("g", 40, 2000, 5, "hostel")];

test("R163: stay cases", async () => {
  const cases = [
    ...raws.map((raw) => {
      try {
        const query = cleanStaySearch(raw, now);
        return { op: "clean", raw, out: { query: order(query), links: stayLinks(query).map((l) => [l.site, l.url]) } as unknown };
      } catch (e) {
        return { op: "clean", raw, out: (e as Error).message as unknown };
      }
    }),
    ...(["booking", "hostelworld"] as StaySite[]).map((site) => ({ op: "page", site, elements: page.elements, text: page.text, out: extractStays(site, page, q).map(order) })),
    ...[{}, { near: "x" }, { maxPrice: 70, type: "hotel" as const }].map((o) => {
      const r = rankStays(cards, { type: "any", ...o });
      return { op: "rank", query: o, out: { names: r.stays.map((c) => c.name), picks: [r.picks.near ?? null, r.picks.cheap ?? null, r.picks.balanced ?? null] } };
    }),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") await writeGolden("travel_stays", cases);
  assert.deepEqual((await readGolden("travel_stays")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
