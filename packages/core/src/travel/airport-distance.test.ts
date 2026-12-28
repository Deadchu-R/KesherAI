import assert from "node:assert/strict";
import { test } from "node:test";
import { greatCircleKm, nearestAirports, type Airport } from "./airport-distance.js";

// Public airport coordinates (approximate, to ~1 km).
const TLV: Airport = { code: "TLV", name: "Ben Gurion", lat: 32.0114, lon: 34.8867 };
const ATH: Airport = { code: "ATH", name: "Athens International", lat: 37.9364, lon: 23.9445 };
const DXB: Airport = { code: "DXB", name: "Dubai International", lat: 25.2532, lon: 55.3657 };
const LHR: Airport = { code: "LHR", name: "Heathrow", lat: 51.47, lon: -0.4543 };
const LGW: Airport = { code: "LGW", name: "Gatwick", lat: 51.1537, lon: -0.1821 };
const STN: Airport = { code: "STN", name: "Stansted", lat: 51.885, lon: 0.235 };

test("greatCircleKm: the same point is 0, and a known pair is about right", () => {
  assert.equal(greatCircleKm(TLV, TLV), 0);
  const tlvToLhr = greatCircleKm(TLV, LHR);
  assert.ok(tlvToLhr > 3500 && tlvToLhr < 3750, `TLV-LHR ${tlvToLhr} km`);
  // Symmetric: the way back is the same distance.
  assert.ok(Math.abs(greatCircleKm(LHR, TLV) - tlvToLhr) < 1e-9);
});

test("nearestAirports: nearest first, whatever the input order", () => {
  const nearLondon = { lat: 51.5, lon: -0.1 };
  const result = nearestAirports(nearLondon, [STN, TLV, LGW, LHR]);
  assert.deepEqual(
    result.map((a) => a.code),
    ["LHR", "LGW", "STN", "TLV"],
  );
  assert.ok(result[0]!.distanceKm < result[1]!.distanceKm);
  assert.ok(result[1]!.distanceKm < result[2]!.distanceKm);
});

test("nearestAirports: maxKm drops the far ones, limit caps the rest", () => {
  const fromTelAviv = { lat: TLV.lat, lon: TLV.lon };
  assert.deepEqual(
    nearestAirports(fromTelAviv, [DXB, ATH, TLV], { maxKm: 1500 }).map((a) => a.code),
    ["TLV", "ATH"],
  );
  assert.deepEqual(
    nearestAirports(fromTelAviv, [DXB, ATH, TLV], { maxKm: 100 }).map((a) => a.code),
    ["TLV"],
  );
  const capped = nearestAirports({ lat: 51.5, lon: -0.1 }, [STN, LGW, LHR], { limit: 2 });
  assert.deepEqual(
    capped.map((a) => a.code),
    ["LHR", "LGW"],
  );
  assert.deepEqual(nearestAirports(fromTelAviv, [TLV], { limit: 0 }), []);
});

test("nearestAirports: an empty list gives an empty result, and bad input throws", () => {
  assert.deepEqual(nearestAirports({ lat: 0, lon: 0 }, []), []);
  assert.throws(() => nearestAirports({ lat: 91, lon: 0 }, [TLV]), RangeError);
  assert.throws(() => nearestAirports({ lat: 0, lon: 0 }, [TLV], { maxKm: -1 }), RangeError);
  assert.throws(() => nearestAirports({ lat: 0, lon: 0 }, [TLV], { limit: 1.5 }), RangeError);
});

test("nearestAirports: the input list is not changed", () => {
  const list = [STN, LHR, LGW];
  nearestAirports({ lat: 51.5, lon: -0.1 }, list);
  assert.deepEqual(
    list.map((a) => a.code),
    ["STN", "LHR", "LGW"],
  );
});
