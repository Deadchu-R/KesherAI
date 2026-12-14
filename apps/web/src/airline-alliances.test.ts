import assert from "node:assert/strict";
import { test } from "node:test";
import { allianceOf, allianceOfCarrier, carriersOf } from "./airline-alliances";
import { alliancesOf, applyFilters, filtersOn, noFilters, type FlightRowData } from "./flight-filters";

const row = (id: string, airline: string): FlightRowData => ({ id, source: "google", airline, out: { stops: 0 }, price: 100, currency: "USD" });

test("alliances: a carrier by name, by code, and by a code in brackets; unknown or no alliance gives none", () => {
  assert.equal(allianceOfCarrier("Turkish Airlines"), "star");
  assert.equal(allianceOfCarrier("TURKISH"), "star");
  assert.equal(allianceOfCarrier("BA"), "oneworld");
  assert.equal(allianceOfCarrier("KLM Royal Dutch Airlines"), "skyteam");
  assert.equal(allianceOfCarrier("Lufthansa (LH)"), "star");
  assert.equal(allianceOfCarrier("Qatar Airways"), "oneworld");
  assert.equal(allianceOfCarrier("Delta Air Lines"), "skyteam");
  assert.equal(allianceOfCarrier("El Al"), undefined);
  assert.equal(allianceOfCarrier("LY"), undefined);
  assert.equal(allianceOfCarrier("Wizz Air"), undefined);
  assert.equal(allianceOfCarrier(""), undefined);
});

test("alliances: a name with its code after it, with or without brackets, and a bare code", () => {
  assert.equal(allianceOfCarrier("Aegean A3"), "star");
  assert.equal(allianceOfCarrier("Aegean (A3)"), "star");
  assert.equal(allianceOfCarrier("Aegean(A3)"), "star");
  assert.equal(allianceOfCarrier("A3"), "star");
  assert.equal(allianceOfCarrier("(A3)"), "star");
  assert.equal(allianceOfCarrier("British Airways BA"), "oneworld");
  assert.equal(allianceOfCarrier("Air France AF"), "skyteam");
  // An unknown code after a known name still matches by the name; an unknown name with an unknown code matches none.
  assert.equal(allianceOfCarrier("Turkish Airlines ZZ"), "star");
  assert.equal(allianceOfCarrier("El Al LY"), undefined);
  assert.equal(allianceOfCarrier("Wizz Air W6"), undefined);
  // A name's own short last word is not read as a code.
  assert.equal(allianceOfCarrier("EVA Air"), "star");
  assert.equal(allianceOf("Aegean A3, Lufthansa LH"), "star");
  assert.deepEqual(alliancesOf([row("y", "Aegean A3")]), [{ alliance: "star", count: 1 }]);
});

test("alliances: a mixed trip counts only when every carrier is in the same alliance", () => {
  assert.deepEqual(carriersOf("Lufthansa, Swiss + Austrian"), ["Lufthansa", "Swiss", "Austrian"]);
  assert.equal(allianceOf("Lufthansa, Swiss"), "star");
  assert.equal(allianceOf("Lufthansa, British Airways"), undefined);
  assert.equal(allianceOf("Aegean / Wizz Air"), undefined);
  assert.equal(allianceOf("Air France & KLM"), "skyteam");
});

test("alliance filter: keeps trips in the picked alliances, keeps rows with no airline, counts as one filter", () => {
  const rows = [row("a", "Lufthansa"), row("b", "British Airways"), row("c", "Wizz Air"), row("d", ""), row("e", "Air France")];
  const ids = (al: Parameters<typeof applyFilters>[1]["alliances"]) => applyFilters(rows, { ...noFilters(), alliances: al }).map((r) => r.id);
  assert.deepEqual(ids(["star"]), ["a", "d"]);
  assert.deepEqual(ids(["star", "skyteam"]), ["a", "d", "e"]);
  assert.deepEqual(ids([]), ["a", "b", "c", "d", "e"]);
  assert.equal(filtersOn({ ...noFilters(), alliances: ["oneworld"] }), 1);
  assert.deepEqual(alliancesOf(rows), [{ alliance: "star", count: 1 }, { alliance: "oneworld", count: 1 }, { alliance: "skyteam", count: 1 }]);
  assert.deepEqual(alliancesOf([row("x", "Wizz Air")]), []);
});
