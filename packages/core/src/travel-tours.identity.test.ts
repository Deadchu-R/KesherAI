/** R164: what the tour search's parts answer, recorded for the Rust port. Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanTourSearch, durationIn, extractTours, starsIn, tourLinks, tourUrl, type TourSite } from "./travel/tours.js";

const now = Date.parse("2027-01-10T12:00:00Z");
const raws: Array<Record<string, unknown>> = [
  {},
  { city: "  Ro\u0007me  ", date: "2027-02-01", interests: ["food", "", 5, "a b & c"], maxPrice: "99.5", currency2: "nis", places: ["Park", { name: "Hall", note: "n", free: true }, { note: "x" }, 7] },
  { city: "Rome", interests: "art", currency2: "usd", maxPrice: "" },
  { city: "Rome", date: "2027-02-30" },
  { city: "Rome", date: "2027-01-09" },
  { city: "Rome", date: null },
  { city: "Rome", maxPrice: 0 },
  { city: "Rome", currency2: "shekel" },
];
const lines = ["4.7", "Rated 4,7 out of 5", "Rating: 9", "3 hours", "2.5h tour", "5 houses", "3 שעות", "90 minutes", "45 דקות", "1 hr.", "nothing"];
const urls: Array<[TourSite, string]> = [
  ["getyourguide", "https://www.getyourguide.com/rome-l33/thing-t123/?x=1#y"],
  ["getyourguide", "https://www.getyourguide.com/rome-l33/"],
  ["getyourguide", "https://evil.test/thing-t1"],
  ["viator", "https://www.viator.com/tours/Rome/Thing/d511-ABC1?pid=2"],
  ["viator", "http://www.viator.com/tours/Rome/Thing/d511-ABC1"],
];
const page = {
  url: "",
  title: "",
  elements: ['1: link "Old  Town walk" → https://www.getyourguide.com/a/old-t1/', '2: link "Old Town walk" → https://www.getyourguide.com/a/old-t1/?r=2', '3: link "Boat trip" → https://www.getyourguide.com/a/boat-t2/', '4: link "xx" → https://www.getyourguide.com/a/x-t3/'],
  text: "Old Town walk\nDuration: 2 hours\n4.8\n1,234 reviews\nMeeting point: the old fountain\nFree cancellation\n€40\nFrom $ 35 \nper person\nBoat trip\n3.9/5\n€ 20\nNon-refundable",
};
const order = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);

test("R164: tour cases", async () => {
  const cases = [
    ...raws.map((raw) => {
      try {
        const r = cleanTourSearch(raw, now);
        return { op: "clean", raw, out: { query: order(r.query), places: r.places.map(order), links: tourLinks(r.query).map((l) => l.url) } as unknown };
      } catch (e) {
        return { op: "clean", raw, out: (e as Error).message as unknown };
      }
    }),
    ...lines.map((line) => ({ op: "line", line, out: [starsIn(line) ?? null, durationIn(line) ?? null] })),
    ...urls.map(([site, url]) => ({ op: "url", site, url, out: tourUrl(site, url) ?? null })),
    { op: "page", elements: page.elements, text: page.text, out: extractTours("getyourguide", page).map(order) },
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") await writeGolden("travel_tours", cases);
  assert.deepEqual((await readGolden("travel_tours")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
