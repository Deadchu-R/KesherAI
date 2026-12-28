/** Golden cases for travel_format.rs (SD6.5): travel/format.ts and geocode.ts. Made-up data only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { flightsText, legText, priceText, staysText } from "../../../packages/core/src/travel/format.js";
import { Geocoder } from "../../../packages/core/src/travel/geocode.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const [price, currency, ils] of [[382, "USD", 1380], [385.5, "EUR", null], [0, "GBP", 0], [-0.4, "ILS", null], [1234567.49, "CHF", 2.5], [-1234.5, "USD", -0.2], [999.5, "ILS", 5]] as const) add("price", [price, currency, ils], priceText(price, currency, ils ?? undefined));
const leg = (departAt: string, arriveAt: string, stops = 0) => ({ departAt, arriveAt, stops });
const legs = [leg("2026-03-12T06:10:00", "2026-03-12T09:05:00"), leg("2026-03-31T23:10", "2026-04-01T02:05+03:00", 1), leg("2026-00-09T06:10", "2026-13-09T09:05", 2), leg("x", "2026-03-12T09:05"), leg("2026-03-12T06:10", "")];
for (const l of legs) add("leg", l, legText(l));
const offer = (i: number) => ({ provider: "duffel", id: `o${i}`, airline: "LY", airlineName: "El Al", israeli: i % 2 === 0, price: 300 + i * 100.5, currency: i % 3 ? "USD" : "ILS", ...(i % 4 ? { ils: 1000 + i } : {}), out: legs[i % 5]!, ...(i % 3 ? { back: legs[(i + 1) % 5] } : {}) });
const offers = (n: number) => Array.from({ length: n }, (_, i) => offer(i));
const result = (list: unknown[], extra: object = {}) => ({ offers: list, used: ["Duffel"], errors: [], noKey: false, test: false, ...extra });
const results = (make: (n: number) => unknown[]) => [result([], { noKey: true }), result([], { used: [] }), result([], { errors: ["Amadeus: busy", ""], test: true }), result(make(1), { rateDate: "2026-03-01" }), result(make(8), { rateDate: "2026-03-01", rateStale: true }), result(make(11), { used: ["Amadeus", "Duffel"], errors: ["x"] })];
const flight = { from: "TLV", to: "LON", depart: "2026-03-12", adults: 1, cabin: "premium_economy" };
for (const q of [flight, { ...flight, return: "2026-03-20", nearby: true, adults: 2, childAges: [1] }, { ...flight, childAges: [8, 1], cabin: "economy", return: "" }]) for (const r of results(offers)) add("flights", { q, r }, flightsText(q as never, r as never));
const stays = (n: number) => Array.from({ length: n }, (_, i) => ({ provider: "amadeus", id: `s${i}`, name: `Hotel ${i}`, price: 500.5 * (i + 1), currency: "EUR", nights: (i % 3) + 1, ...(i % 2 ? { ils: 2001 * i } : {}) }));
for (const guests of [1, 3]) for (const r of results(stays)) { const q = { city: "Rome", checkin: "2026-03-12", checkout: "2026-03-15", guests }; add("stays", { q, r }, staysText(q, r as never)); }

// The geocoder: a sequence of look-ups with one cache file and a fake clock.
type Run = { names: string[]; city: string; answers: Array<[number, string] | null>; stopAfter?: number; fresh?: boolean };
const hit = (lat: unknown, lon: unknown) => JSON.stringify([{ lat, lon }]);
const runs: Run[] = [
  { names: [" Alpha ", "Beta", "Alpha", "", "  "], city: "Rome", answers: [[200, hit("41.9000", "12.5")], [200, "[]"]] },
  { names: ["ALPHA", "beta", "Gamma & co", "Delta", "Eps", "Zeta"], city: "Rome", answers: [null, [500, ""], [200, "not json"], [429, ""]] },
  { names: ["Gamma & co", "Delta", "Eps"], city: "Rome", answers: [[200, hit(91, 0)], [200, hit(null, 0)], [200, '{"lat":1}']], fresh: true },
  { names: ["Zeta", "Eta", "Theta"], city: "Rome", answers: [[403, hit(1, 2)]] },
  { names: ["Alpha", "Iota", "Kappa"], city: "Rome", answers: [[200, hit(1, -180)]], stopAfter: 1 },
  { names: Array.from({ length: 23 }, (_, i) => `n${i}`), city: "Paris", answers: Array.from({ length: 20 }, (_, i) => [200, i % 5 ? hit(i, i) : "[null]"] as [number, string]) },
  { names: [`${"a".repeat(118)}😀b`], city: "Paris", answers: [[200, hit(3, 4)]] },
];
const dir = mkdtempSync(join(tmpdir(), "geo-"));
const file = join(dir, "cache.json");
writeFileSync(file, '{"old|rome":{"lat":1,"lon":2},"gone|rome":null}');
add("cache-start", null, readFileSync(file, "utf8"));
let now = 1000;
let queue: Run["answers"] = [];
let asked: unknown[] = [];
let slept: number[] = [];
let stop = new AbortController();
let left = Infinity;
const make = () => new Geocoder(file, async (url, init) => {
  asked.push({ url, headers: Object.entries(init!.headers!) });
  if (--left === 0) stop.abort();
  const a = queue.shift();
  if (!a) throw new Error("offline");
  return { ok: a[0] >= 200 && a[0] < 300, status: a[0], json: async () => JSON.parse(a[1]), text: async () => a[1] };
}, { now: () => now, sleep: async (ms) => void (slept.push(ms), (now += ms)) });
let geo = make();
for (const r of runs) {
  if (r.fresh) geo = make();
  queue = [...r.answers];
  asked = [];
  slept = [];
  stop = new AbortController();
  left = r.stopAfter ?? Infinity;
  now += 500;
  const got = await geo.lookup(r.names, r.city, stop.signal);
  add("lookup", r, { asked, slept, points: Object.entries(got.points), missing: got.missing, cache: readFileSync(file, "utf8") });
}
rmSync(dir, { recursive: true, force: true });
writeGolden("travel-format", cases);
