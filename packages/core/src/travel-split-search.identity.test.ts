/** R162: what the split search answers, recorded for the Rust port. Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { monthCalendar, splitSearch, type SplitInput } from "./travel/split-search.js";

const fare = (origin: string, destination: string, day: number, hour: number, price: number, extra: Record<string, unknown> = {}) => ({
  origin,
  destination,
  date: `2027-03-${String(day).padStart(2, "0")}`,
  departAt: `2027-03-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00+02:00`,
  price,
  airline: "XX",
  flightNumber: `${day}${hour}`,
  transfers: 0,
  ...extra,
});

const out = [fare("TLV", "BKK", 10, 8, 500.105), fare("TLV", "BKK", 10, 6, 450, { transfers: 1 }), fare("TLV", "BKK", 11, 9, 450)];
const back = [fare("BKK", "TLV", 10, 23, 100), fare("BKK", "TLV", 15, 10, 300), fare("BKK", "TLV", 20, 10, 250.5, { url: "https://x.test" })];
const roundTrips = [fare("TLV", "BKK", 10, 7, 900, { returnDate: "2027-03-17", returnTransfers: 1 }), fare("TLV", "BKK", 12, 7, 10)];
const first = [fare("TLV", "ATH", 10, 6, 100, { minutes: 120 }), fare("TLV", "ATH", 9, 6, 80)];
const second = [fare("ATH", "BKK", 10, 11, 200), fare("ATH", "BKK", 10, 13, 210), fare("ATH", "BKK", 13, 13, 90), fare("ATH", "BKK", 9, 23, 50)];
const hubs = [{ hub: "ath", first, second }, { hub: "tlv", first, second }];

test("R162: split search cases", async () => {
  const inputs: SplitInput[] = [
    { from: "TLV", to: "BKK", returnTrip: false, out, hubs },
    { from: "TLV", to: "BKK", returnTrip: true, out, back, roundTrips, hubs },
    { from: "TLV", to: "BKK", returnTrip: true, out, back, roundTrips, hubs, limit: 2, maxGapDays: 9, minConnectionHours: 0 },
    { from: "TLV", to: "BKK", returnTrip: false, out: [], hubs, maxGapDays: 0, limit: 0 },
  ];
  const cases = [...inputs.map((input) => ({ input, out: splitSearch(input) as unknown })), { input: { calendar: [...back, ...out] }, out: monthCalendar([...back, ...out]) as unknown }];
  if (process.env.KESHER_GOLDEN_WRITE === "1") await writeGolden("travel_split_search", cases);
  assert.deepEqual((await readGolden("travel_split_search")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
