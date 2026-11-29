import { test } from "node:test";
import assert from "node:assert/strict";
import { ARCHIVE_URL, CLIMATE_YEARS, FORECAST_URL, GEOCODE_URL, TripWeather, dayScore, parseDaily, weatherPlan, weatherScore } from "./weather.js";
import type { HttpFetch } from "./types.js";

/** A fake fetch that answers by URL prefix and records the URLs. */
function fake(answer: (url: string) => unknown, seen: string[] = []): HttpFetch {
  return async (url) => {
    seen.push(url);
    const body = answer(url);
    return { ok: body !== undefined, status: body === undefined ? 500 : 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
}
const daily = (tmax: number[], rain: number[]) => ({ daily: { time: tmax.map((_, i) => `d${i}`), temperature_2m_max: tmax, precipitation_sum: rain } });

test("weather: a warm dry day scores 1, cold, very hot or wet days less", () => {
  assert.equal(dayScore({ tmax: 25, rain: 0 }), 1);
  assert.equal(dayScore({ tmax: 8, rain: 0 }), 0);
  assert.equal(dayScore({ tmax: 38, rain: 0 }), 0);
  assert.ok(dayScore({ tmax: 25, rain: 3 }) < 0.7 && dayScore({ tmax: 25, rain: 3 }) > 0.5);
  assert.equal(dayScore({ tmax: 25, rain: 30 }), 0.5);
  assert.ok(dayScore({ tmax: 15, rain: 0 }) > dayScore({ tmax: 10, rain: 0 }));
});

test("weather: the summary averages the days; climate divides rainy days by the years", () => {
  assert.deepEqual(weatherScore([{ tmax: 24, rain: 0 }, { tmax: 26, rain: 5 }], "forecast"), { kind: "forecast", score: Math.round(((1 + dayScore({ tmax: 26, rain: 5 })) / 2) * 100), tempMax: 25, rainyDays: 1, days: 2 });
  const c = weatherScore(Array.from({ length: 9 }, (_, i) => ({ tmax: 20, rain: i < 3 ? 2 : 0 })), "climate", 3)!;
  assert.equal(c.days, 3);
  assert.equal(c.rainyDays, 1);
  assert.equal(weatherScore([], "forecast"), undefined);
});

test("weather: forecast within 16 days, else the same days in the last years (capped at two weeks, 29 Feb safe)", () => {
  assert.deepEqual(weatherPlan("2027-03-05", "2027-03-10", "2027-03-01"), { kind: "forecast", ranges: [["2027-03-05", "2027-03-10"]] });
  const far = weatherPlan("2028-02-29", "2028-04-01", "2027-11-01");
  assert.equal(far.kind, "climate");
  assert.equal(far.ranges.length, CLIMATE_YEARS);
  assert.deepEqual(far.ranges[0], ["2027-03-01", "2027-03-13"]);
  // Ends past the forecast's reach: climate.
  assert.equal(weatherPlan("2027-03-10", "2027-03-20", "2027-03-01").kind, "climate");
});

test("weather: parseDaily keeps only days with both numbers", () => {
  assert.deepEqual(parseDaily({ daily: { temperature_2m_max: [20, null, 22], precipitation_sum: [0, 1, "x"] } }), [{ tmax: 20, rain: 0 }]);
  assert.deepEqual(parseDaily(null), []);
});

test("weather: forTrip asks the forecast for a near trip and the archive per year for a far one, cached", async () => {
  const seen: string[] = [];
  const now = Date.parse("2027-03-01T08:00:00Z");
  const w = new TripWeather(fake(() => daily([25, 25], [0, 0]), seen), () => now);
  const near = await w.forTrip({ lat: 41.9, lon: 12.5 }, "2027-03-05", "2027-03-06");
  assert.equal(near?.kind, "forecast");
  assert.equal(near?.score, 100);
  assert.ok(seen[0]!.startsWith(FORECAST_URL) && seen[0]!.includes("start_date=2027-03-05") && seen[0]!.includes("latitude=41.90"));
  await w.forTrip({ lat: 41.9, lon: 12.5 }, "2027-03-05", "2027-03-06");
  assert.equal(seen.length, 1, "the second ask is served from the cache");
  const far = await w.forTrip({ lat: 41.9, lon: 12.5 }, "2027-08-01", "2027-08-02");
  assert.equal(far?.kind, "climate");
  assert.equal(seen.filter((u) => u.startsWith(ARCHIVE_URL)).length, CLIMATE_YEARS);
});

test("weather: place uses the table, else geocodes the city; a failed answer throws and is not cached", async () => {
  const seen: string[] = [];
  const w = new TripWeather(fake((u) => (u.includes("Tbilisi") ? { results: [{ name: "Tbilisi", latitude: 41.7, longitude: 44.8 }] } : u.includes("Nowhere") ? { results: [] } : undefined), seen));
  assert.deepEqual(await w.place("fco"), { lat: 41.8, lon: 12.24 });
  assert.equal(seen.length, 0);
  assert.deepEqual(await w.place("XYZ", "Tbilisi"), { lat: 41.7, lon: 44.8 });
  assert.ok(seen[0]!.startsWith(GEOCODE_URL));
  assert.equal(await w.place("XYZ", "Nowhere"), undefined);
  await assert.rejects(w.place("QQQ", "Broken"));
});
