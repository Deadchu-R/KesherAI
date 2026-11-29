import { test } from "node:test";
import assert from "node:assert/strict";
import { bestText, rankBest, type BestInput } from "./best-option.js";

const w = (score: number, rainyDays = 0, days = 7) => ({ kind: "forecast" as const, score, tempMax: 24, rainyDays, days });

test("best option: price weighs most, but better weather and a direct flight can beat a slightly cheaper trip", () => {
  const list: BestInput[] = [
    { to: "ATH", depart: "2027-05-01", return: "2027-05-07", price: { amount: 300, currency: "USD", ils: 1100 }, minutes: 260, stops: 0, weather: w(95) },
    { to: "LON", depart: "2027-05-01", return: "2027-05-07", price: { amount: 290, currency: "USD", ils: 1050 }, minutes: 600, stops: 1, weather: w(30, 4) },
    { to: "ROM", depart: "2027-05-01", return: "2027-05-07", price: { amount: 400, currency: "USD", ils: 1450 }, minutes: 380, stops: 0, weather: w(90) },
  ];
  const r = rankBest(list);
  assert.deepEqual(r.map((x) => x.to), ["ATH", "LON", "ROM"]);
  assert.deepEqual(r.map((x) => x.rank), [1, 2, 3]);
  assert.ok(r[0]!.reasons.includes("fastest") && r[0]!.reasons.includes("best-weather"));
  assert.ok(r[1]!.reasons.includes("cheapest") && r[1]!.reasons.includes("rainy"));
  assert.equal(r[0]!.overCheapest, 50);
  assert.equal(r[1]!.overCheapest, 0);
  assert.ok(r[0]!.score > r[1]!.score);
});

test("best option: no price goes last with score 0; missing weather is neutral and said", () => {
  const r = rankBest([
    { to: "BCN", depart: "2027-06-01", weather: w(80) },
    { to: "ATH", depart: "2027-06-01", price: { amount: 200, currency: "USD" }, stops: 0 },
    { to: "ROM", depart: "2027-06-01", price: { amount: 250, currency: "USD" }, stops: 0 },
  ]);
  assert.deepEqual(r.map((x) => x.to), ["ATH", "ROM", "BCN"]);
  assert.equal(r[2]!.score, 0);
  assert.deepEqual(r[2]!.reasons, ["no-price"]);
  assert.ok(r[0]!.reasons.includes("weather-unknown"));
  // Equal stops everywhere: "fewest stops" is not a reason.
  assert.ok(!r[0]!.reasons.includes("fewest-stops"));
});

test("best option: mixed shekel and dollar prices compare on the amount", () => {
  const r = rankBest([
    { to: "ATH", depart: "2027-06-01", price: { amount: 300, currency: "USD", ils: 1100 } },
    { to: "ROM", depart: "2027-06-01", price: { amount: 200, currency: "USD" } },
  ]);
  assert.equal(r[0]!.to, "ROM");
});

test("best option: the text names the weights, each option and the weather credit", () => {
  const t = bestText({ options: rankBest([{ to: "ATH", depart: "2027-06-01", return: "2027-06-05", price: { amount: 200, currency: "USD", ils: 740 }, weather: w(90, 1, 5) }, { to: "ROM", depart: "2027-06-01" }]), errors: ["ROM 2027-06-01: no flights found"], weatherCredit: "Weather data by Open-Meteo.com" });
  assert.match(t, /price 50 %/);
  assert.match(t, /1\. ATH 2027-06-01→2027-06-05: ₪740, score \d+, 24°C, 1\/5 rainy days \(forecast\)/);
  assert.match(t, /2\. ROM 2027-06-01: no price, score 0/);
  assert.match(t, /Open-Meteo/);
  assert.match(t, /Not found: ROM/);
});
