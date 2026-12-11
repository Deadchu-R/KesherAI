import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool } from "@kesher/agent";
import { bestTrips, cleanBestBody, runBest } from "./best-run.js";

/** A fake `travel_search_flights`: a price per destination, none for the rest. */
function fakeFlights(prices: Record<string, number>, seen: Array<Record<string, unknown>> = []): AgentTool {
  return {
    risk: "read",
    spec: { name: "travel_search_flights", description: "", inputSchema: { type: "object" } },
    async run(input) {
      seen.push(input);
      const p = prices[String(input.to)];
      return { output: "rows", surface: { kind: "flight-offers", data: { rows: p === undefined ? [] : [{ id: "x", source: "google", out: { stops: 0, minutes: 100 }, price: p, currency: "USD", ils: p * 4 }] } } };
    },
  };
}

test("best trips: every destination on every date pair, codes upper-cased and de-duplicated, bounded", () => {
  assert.deepEqual(bestTrips(["fco", "ATH", "FCO"], [{ depart: "2027-05-01", return: "2027-05-06" }, { depart: "2027-05-08" }]), [
    { to: "FCO", depart: "2027-05-01", return: "2027-05-06" },
    { to: "FCO", depart: "2027-05-08" },
    { to: "ATH", depart: "2027-05-01", return: "2027-05-06" },
    { to: "ATH", depart: "2027-05-08" },
  ]);
  assert.deepEqual(bestTrips("FCO", null), []);
  // A long list never grows past 7 x 7 before the 2-6 check refuses it.
  const many = bestTrips(Array.from({ length: 50 }, (_, i) => `A${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`), Array.from({ length: 50 }, () => ({ depart: "2027-05-01" })));
  assert.equal(many.length, 49);
  assert.deepEqual(cleanBestBody({ options: many }), { error: "Pick 2 to 6 trips to compare." });
});

test("best run: searches each trip in turn with the travellers, ranks the cheapest first, names what was not found", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const q = cleanBestBody({ from: "tlv", adults: 2, options: bestTrips(["ATH", "ROM", "BCN"], [{ depart: "2027-05-01" }]) });
  assert.ok(!("error" in q));
  const r = await runBest(q, fakeFlights({ ATH: 200, ROM: 150 }, seen), undefined, new AbortController().signal);
  assert.deepEqual(seen.map((s) => [s.from, s.to, s.adults]), [["TLV", "ATH", 2], ["TLV", "ROM", 2], ["TLV", "BCN", 2]]);
  assert.deepEqual(r.options.map((o) => o.to), ["ROM", "ATH", "BCN"]);
  assert.equal(r.options[0]!.price?.ils, 600);
  assert.match(r.errors[0]!, /BCN 2027-05-01: no flights found/);
});

test("best run: a stopped search asks no more trips", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const stop = new AbortController();
  stop.abort();
  const q = cleanBestBody({ options: bestTrips(["ATH", "ROM"], [{ depart: "2027-05-01" }]) });
  assert.ok(!("error" in q));
  const r = await runBest(q, fakeFlights({ ATH: 1 }, seen), undefined, stop.signal);
  assert.equal(seen.length, 0);
  assert.equal(r.options.length, 0);
});

test("travel_best_option: destinations × dates ranked as the chat's card, with the origin; too few trips refused", async () => {
  const { bestTool } = await import("./tools.js");
  const tool = bestTool(fakeFlights({ ATH: 200, ROM: 150 }), undefined);
  const run = (input: Record<string, unknown>) => tool.run(input, { signal: new AbortController().signal } as never);
  const r = await run({ from: "tlv", destinations: ["ath", "rom"], dates: [{ depart: "2027-05-01", return: "2027-05-06" }] });
  assert.match(r.output, /^Best option of 2 trips/);
  assert.match(r.output, /1\. ROM 2027-05-01→2027-05-06: ₪600/);
  const s = r.surface as { kind: string; data: { from?: string; options: Array<{ to: string }> } };
  assert.equal(s.kind, "travel-best");
  assert.equal(s.data.from, "TLV");
  assert.deepEqual(s.data.options.map((o) => o.to), ["ROM", "ATH"]);
  assert.match((await run({ destinations: ["ATH"], dates: [{ depart: "2027-05-01" }] })).output, /^Error: Pick 2 to 6 trips/);
  assert.match((await run({ destinations: ["ATH", "ROM"], dates: [{ depart: "2027-05-08", return: "2027-05-01" }] })).output, /^Error: Each trip needs/);
  assert.match((await run({ destinations: ["BCN", "LIS"], dates: [{ depart: "2027-05-01" }] })).output, /^Error: no flights were found/);
});
