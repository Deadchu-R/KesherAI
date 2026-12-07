import assert from "node:assert/strict";
import { test } from "node:test";
import { duffel } from "./duffel.js";
import { flightSiteLinks } from "./flight-sites.js";
import { metroOf, searchCode } from "./metro.js";
import { cleanFlightQuery } from "./service.js";
import type { FlightQuery, HttpFetch } from "./types.js";

const NOW = Date.parse("2027-01-05T10:00:00Z");
const Q: FlightQuery = { from: "TLV", to: "LHR", depart: "2027-03-10", return: "2027-03-17", adults: 1, cabin: "economy" };

test("metro: an airport maps to its city, a city code to itself; a single-airport city is left alone", () => {
  assert.equal(metroOf("lgw")?.code, "LON");
  assert.equal(metroOf("LON")?.name, "London");
  assert.equal(metroOf("SHA")?.code, "SHA", "a city code that is also an airport code stays the city");
  assert.equal(metroOf("TLV"), undefined);
  assert.equal(searchCode("EWR", true), "NYC");
  assert.equal(searchCode("EWR", false), "EWR");
  assert.equal(searchCode("TLV", true), "TLV");
});

test("nearby: the query keeps it only when asked", () => {
  assert.equal(cleanFlightQuery({ to: "LHR", depart: "2027-03-10", nearby: true }, "TLV", NOW).nearby, true);
  assert.equal(cleanFlightQuery({ to: "LHR", depart: "2027-03-10", nearby: "true" }, "TLV", NOW).nearby, true);
  assert.equal("nearby" in cleanFlightQuery({ to: "LHR", depart: "2027-03-10" }, "TLV", NOW), false);
  assert.equal("nearby" in cleanFlightQuery({ to: "LHR", depart: "2027-03-10", nearby: "yes please" }, "TLV", NOW), false);
});

test("nearby: each site gets its own form (Google the city's name, Skyscanner the alts flags, Kayak ,nearby)", () => {
  const [g, s, k] = flightSiteLinks({ ...Q, nearby: true });
  assert.match(new URL(g!.url).searchParams.get("q")!, /from TLV to London on 2027-03-10/);
  assert.match(s!.url, /\/tlv\/lhr\/270310\/270317\/\?.*&outboundaltsenabled=true&inboundaltsenabled=true$/);
  assert.match(k!.url, /^https:\/\/www\.kayak\.com\/flights\/TLV,nearby-LHR,nearby\/2027-03-10\/2027-03-17\/1adults/);
  const [g0, s0, k0] = flightSiteLinks(Q);
  assert.match(new URL(g0!.url).searchParams.get("q")!, /from TLV to LHR/);
  assert.doesNotMatch(s0!.url, /altsenabled/);
  assert.doesNotMatch(k0!.url, /nearby/);
});

test("nearby: an airline API is asked for the city code both ways", async () => {
  const bodies: string[] = [];
  const http: HttpFetch = async (_url, init) => {
    bodies.push(String(init?.body ?? ""));
    return { ok: true, status: 200, json: async () => ({ data: { offers: [] } }), text: async () => "" };
  };
  await duffel({ token: "t", http }).searchFlights({ ...Q, nearby: true });
  const slices = (JSON.parse(bodies[0]!) as { data: { slices: Array<{ origin: string; destination: string }> } }).data.slices;
  assert.deepEqual(slices.map((x) => `${x.origin}-${x.destination}`), ["TLV-LON", "LON-TLV"]);
});
