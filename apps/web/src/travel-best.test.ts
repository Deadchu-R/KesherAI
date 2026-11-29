import { test } from "node:test";
import assert from "node:assert/strict";
import { BEST_MAX, bestCandidates, parseBest, parseDestinations, splitDeals } from "./travel-best";
import type { FlightData, FlightOption } from "./flights-surface";

test("best option: destinations are parsed as codes; trips are destinations × ticked date pairs, 2 to 6", () => {
  assert.deepEqual(parseDestinations("rom, ath;ROM bcn"), { codes: ["ROM", "ATH", "BCN"], bad: false });
  assert.equal(parseDestinations("rome").bad, true);
  const r = bestCandidates(["ROM", "ATH"], [{ depart: "2027-05-01", back: "2027-05-07" }], "TLV");
  assert.deepEqual(r, { ok: true, trips: [{ to: "ROM", depart: "2027-05-01", return: "2027-05-07" }, { to: "ATH", depart: "2027-05-01", return: "2027-05-07" }] });
  // One destination on two date pairs is a comparison too.
  assert.ok(bestCandidates(["ROM"], [{ depart: "2027-05-01" }, { depart: "2027-06-01" }]).ok);
  assert.deepEqual(bestCandidates(["ROM", "TLV"], [{ depart: "2027-05-01" }], "TLV"), { ok: false, error: "few" });
  assert.deepEqual(bestCandidates(["ROM", "ATH", "BCN", "LIS"], [{ depart: "2027-05-01" }, { depart: "2027-06-01" }]), { ok: false, error: "many" });
  assert.equal(BEST_MAX, 6);
  assert.deepEqual(bestCandidates(["ROM", "ATH"], [{ depart: "2027-05-07", back: "2027-05-01" }]), { ok: false, error: "dates" });
});

test("best option: the answer is checked; unknown reasons and bad weather are dropped; sorted by rank", () => {
  const d = parseBest({ options: [
    { to: "ROM", depart: "2027-05-01", rank: 2, score: 140, reasons: ["cheapest", "hack"], price: { amount: 200, currency: "USD", ils: 740 }, weather: { kind: "x", score: 1 } },
    { to: "ATH", depart: "2027-05-01", return: "2027-05-07", rank: 1, score: 80, reasons: ["best-weather"], weather: { kind: "climate", score: 90, tempMax: 26, rainyDays: 0, days: 7 }, minutes: 120 },
    { to: 5, depart: "x", rank: 3, score: 1 },
  ], errors: ["x", 3] })!;
  assert.deepEqual(d.options.map((o) => o.to), ["ATH", "ROM"]);
  assert.equal(d.options[1]!.score, 100);
  assert.deepEqual(d.options[1]!.reasons, ["cheapest"]);
  assert.equal(d.options[1]!.weather, undefined);
  assert.equal(d.options[0]!.weather?.kind, "climate");
  assert.deepEqual(d.errors, ["x"]);
  assert.match(d.weatherCredit, /Open-Meteo/);
  assert.equal(parseBest({}), undefined);
});

const leg = (from: string, to: string, date: string, extra: Partial<FlightOption["legs"][number]> = {}) => ({ from, to, date, departAt: `${date}T08:00:00+02:00`, price: 0, airline: "W6", flightNumber: `${from}${to}`, transfers: 0, ...extra });
const opt = (kind: FlightOption["kind"], total: number, legs: FlightOption["legs"], extra: Partial<FlightOption> = {}): FlightOption => ({ kind, total, direct: true, legs, warnings: kind === "self-transfer" ? ["self-transfer", "check-visa"] : [], ...extra });
const DATA = (options: FlightOption[]): FlightData => ({ from: "TLV", to: "FCO", month: "2027-03", currency: "USD", calendar: { out: [] }, options, hubs: ["ATH"], fetchedAt: 0, stale: false, errors: [], source: "" }) as unknown as FlightData;

test("split tickets: self-transfers on the chosen days cheaper than the cheapest normal ticket, with the saving and the bonus stopover", () => {
  const d = DATA([
    opt("round-trip", 300, [leg("TLV", "FCO", "2027-03-10", { returnDate: "2027-03-17" })]),
    opt("self-transfer", 220, [leg("TLV", "ATH", "2027-03-10"), leg("ATH", "FCO", "2027-03-11"), leg("FCO", "TLV", "2027-03-17")], { hub: "ATH", gapHours: 26 }),
    opt("self-transfer", 250, [leg("TLV", "ATH", "2027-03-10"), leg("ATH", "FCO", "2027-03-10"), leg("FCO", "TLV", "2027-03-17")], { hub: "ATH", gapHours: 4 }),
    opt("self-transfer", 320, [leg("TLV", "ATH", "2027-03-10"), leg("ATH", "FCO", "2027-03-10"), leg("FCO", "TLV", "2027-03-17")], { hub: "ATH", gapHours: 5 }),
    // Another week: out of the window.
    opt("self-transfer", 100, [leg("TLV", "ATH", "2027-03-20"), leg("ATH", "FCO", "2027-03-20"), leg("FCO", "TLV", "2027-03-27")], { hub: "ATH", gapHours: 5 }),
  ]);
  const r = splitDeals(d, "2027-03-10", "2027-03-17");
  assert.equal(r.regular, 300);
  assert.deepEqual(r.deals.map((x) => [x.option.total, x.saving, x.stopover]), [[220, 80, true], [250, 50, false]]);
  // ± 10 is capped at 7 days; the far one is still out (10 days away).
  assert.equal(splitDeals(d, "2027-03-10", "2027-03-17", 10).deals.length, 2);
  // ± 7 from the 13th catches the 20th.
  assert.equal(splitDeals(d, "2027-03-13", "2027-03-20", 7).deals[0]!.option.total, 100);
  // One way with no normal ticket: every self-transfer counts, no saving.
  const ow = splitDeals(DATA([opt("self-transfer", 90, [leg("TLV", "ATH", "2027-03-10"), leg("ATH", "FCO", "2027-03-10")], { hub: "ATH", gapHours: 3 })]), "2027-03-10", undefined);
  assert.equal(ow.regular, undefined);
  assert.equal(ow.deals[0]!.saving, undefined);
});
