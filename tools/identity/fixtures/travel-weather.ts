/** Golden cases for travel_weather.rs (SD6.4): travel/weather.ts, metro.ts, carriers.ts. Made-up answers only. */
import { airlineName, isIsraeli } from "../../../packages/core/src/travel/carriers.js";
import { metroOf, METRO_CITIES, searchCode } from "../../../packages/core/src/travel/metro.js";
import { dayScore, parseDaily, TripWeather, weatherPlan, weatherScore } from "../../../packages/core/src/travel/weather.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("cities", null, METRO_CITIES.map((c) => [c.code, c.name, c.airports]));
for (const code of ["lhr", "LON", " sha ", "PVG", "IST", "saw", "TLV", "", "xx", "ewr"]) {
  add("metro", code, metroOf(code)?.code);
  for (const nearby of [true, false]) add("search", [code, nearby], searchCode(code, nearby));
}
for (const code of ["ly", "6h", "IZ", "a3", "KL", "zz", "U2"]) {
  add("israeli", code, isIsraeli(code));
  for (const given of [null, "", "EL AL ISRAEL AIRLINES", "Some Air", "ABC", "AIR-BALTIC  CORP", "ÉCLAIR ΑΕΡΟ 9A", "Ab CD", "123 456"]) add("name", [code, given], airlineName(code, given ?? undefined));
}
const days = [-5, 8, 12.3, 20.9, 21, 24, 28, 28.5, 37, 38, 45].flatMap((tmax) => [0, 0.9, 1, 5, 9.9, 10, 40].map((rain) => ({ tmax, rain })));
for (const d of days) add("day", d, dayScore(d));
for (const [from, to, years] of [[0, 0, 1], [0, 1, 1], [0, 7, 1], [10, 30, 3], [3, 45, 3], [20, 25, 0], [0, 77, 2]]) add("score", { days: days.slice(from, to), years }, weatherScore(days.slice(from, to), "climate", years));
for (const [start, end, today] of [
  ["2026-03-01", "2026-03-05", "2026-02-20"],
  ["2026-03-01", "2026-02-01", "2026-03-01"],
  ["2026-03-01", "2026-04-30", "2026-03-01"],
  ["2026-03-07", "2026-03-16", "2026-03-01"],
  ["2026-03-07", "2026-03-17", "2026-03-01"],
  ["2026-02-28", "2026-03-02", "2026-03-01"],
  ["2028-02-29", "2028-02-29", "2026-03-01"],
  ["2026-02-31", "2026-03-20", "2026-01-01"],
  ["2026-12-25", "2027-01-20", "2026-12-28"],
]) add("plan", [start, end, today], weatherPlan(start!, end!, today!));
const daily = (t: unknown[], r: unknown[]) => ({ daily: { temperature_2m_max: t, precipitation_sum: r } });
for (const raw of [daily([20, "3", null, 25, 30], [0, 1, 2, 12, null]), daily([22], []), {}, null, [], { daily: [] }, daily([1.5, 2], [3, 4, 5])]) add("daily", raw, parseDaily(raw));

type Step = { op: "place" | "trip"; now: number; args: unknown[]; answers: Array<[number, string]> };
const T = Date.parse("2026-03-01T12:00:00Z");
const found = JSON.stringify({ results: [{ latitude: 10.125, longitude: "-20.375", name: "Example" }] });
const week = JSON.stringify(daily([22, 25, 31], [0, 2, 0]));
const steps: Step[] = [
  { op: "place", now: T, args: ["tlv", null], answers: [] },
  { op: "place", now: T, args: ["ZZZ", "  Example City & more "], answers: [[200, found]] },
  { op: "place", now: T + 1000, args: ["ZZZ", "example city & MORE"], answers: [] },
  { op: "place", now: T + 86_400_000, args: ["ZZZ", "Example City & more"], answers: [[200, '{"results":[]}']] },
  { op: "place", now: T + 86_400_001, args: ["ZZZ", "example city & more"], answers: [] },
  { op: "place", now: T, args: ["Z", ""], answers: [] },
  { op: "place", now: T, args: ["QQ", null], answers: [[500, "no"]] },
  { op: "place", now: T, args: ["QQ", null], answers: [[200, '{"results":[{"latitude":null,"longitude":true,"name":5}]}']] },
  { op: "place", now: T, args: ["ZZZ", `${"a".repeat(59)}😀`], answers: [[200, '{"results":[{"latitude":1,"longitude":2,"name":""}]}']] },
  { op: "trip", now: T, args: [{ lat: 10.125, lon: -20.375 }, "2026-03-03", "2026-03-05"], answers: [[200, week]] },
  { op: "trip", now: T + 5, args: [{ lat: 10.1251, lon: -20.3751 }, "2026-03-03", "2026-03-05"], answers: [] },
  { op: "trip", now: T, args: [{ lat: -0.001, lon: 1.005 }, "2026-08-01", "2026-08-08"], answers: [[200, week], [200, week], [200, "{}"]] },
  { op: "trip", now: T, args: [{ lat: 0.625, lon: -0.375 }, "2026-08-01", "2026-08-08"], answers: [[200, "{}"], [200, "{}"], [200, "{}"]] },
  { op: "trip", now: T, args: [{ lat: 1, lon: 2 }, "2026-08-01", "2026-08-08"], answers: [[429, ""]] },
];
let now = T;
let queue: Array<[number, string]> = [];
let asked: string[] = [];
const weather = new TripWeather(async (url) => {
  asked.push(url);
  const answer = queue.shift();
  if (!answer) {
    console.error("a step asked for more than it has", url);
    process.exit(1);
  }
  const [status, body] = answer;
  return { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(body), text: async () => body };
}, () => now);
for (const s of steps) {
  now = s.now;
  queue = [...s.answers];
  asked = [];
  let out: unknown;
  try {
    out = s.op === "place" ? await weather.place(s.args[0] as string, (s.args[1] as string | null) ?? undefined) : await weather.forTrip(s.args[0] as { lat: number; lon: number }, s.args[1] as string, s.args[2] as string);
  } catch (e) {
    out = { error: (e as Error).message };
  }
  add("step", s, { asked, out: out ?? null });
}
writeGolden("travel-weather", cases);
