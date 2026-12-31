import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain .mjs helper without types.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  bestPerDay,
  cheapestPerCity,
  DEFAULT_COOLDOWN_MS,
  FLIGHTS_TIMEOUT_MS,
  FLIGHTS_TTL_MS,
  MAX_COOLDOWN_MS,
  parseTravelpayoutsFare,
  retryAfterMs,
  TRAVELPAYOUTS_URL,
  travelpayouts,
  type Fare,
} from "./travel/flights.js";

/** One `prices_for_dates` entry (made-up data). */
function entry(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { origin: "tlv", destination: "rom", origin_airport: "TLV", destination_airport: "FCO", price: 120.5, airline: "LY", flight_number: 381, departure_at: "2027-03-12T06:10:00+02:00", transfers: 0, duration_to: 215, link: "/search/TLV1203ROM1?t=1", ...extra };
}

function fare(extra: Partial<Fare> = {}): Fare {
  // Members in the order the parser writes them, so the output's key order is the app's.
  const f = { date: "2027-03-12", departAt: "2027-03-12T06:10:00+02:00", price: 100, airline: "LY", flightNumber: "381", transfers: 0, origin: "TLV", destination: "FCO", ...extra };
  const { date, departAt, price, airline, flightNumber, transfers, returnTransfers, origin, destination } = f;
  return { date, departAt, price, airline, flightNumber, transfers, ...(returnTransfers === undefined ? {} : { returnTransfers }), origin, destination };
}

/** Runs the source with a fake fetch; the calls and the result or the error are what is compared. */
async function run(c: { kind: "month" | "pairs" | "anywhere"; token: string; q: Record<string, unknown>; status: number; retryAfter?: string | null; body: unknown; now: number }) {
  const calls: Array<{ url: string; token: unknown; accept: unknown }> = [];
  const http = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, token: init?.headers?.["X-Access-Token"], accept: init?.headers?.Accept });
    return {
      status: c.status,
      ok: c.status >= 200 && c.status < 300,
      headers: { get: (k: string) => (k === "retry-after" ? (c.retryAfter ?? null) : null) },
      json: async () => {
        if (typeof c.body === "string") throw new SyntaxError("bad json");
        return c.body;
      },
    };
  }) as never;
  const src = travelpayouts({ token: c.token, http, now: () => c.now });
  try {
    const q = c.q as never;
    const result = c.kind === "month" ? await src.month(q) : c.kind === "pairs" ? await src.pairs!(q) : await src.anywhere!(q);
    return { calls, result };
  } catch (e) {
    const err = e as { code?: string; message: string; retryAfterMs?: number };
    return { calls, error: { code: err.code, message: err.message, ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}) } };
  }
}

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  cases.push({ fn: "constants", in: null, out: { FLIGHTS_TIMEOUT_MS, DEFAULT_COOLDOWN_MS, MAX_COOLDOWN_MS, TRAVELPAYOUTS_URL, FLIGHTS_TTL_MS } });

  const now = Date.parse("2027-01-01T00:00:00Z");
  const retry: Array<string | null | undefined> = [null, undefined, "", "   ", "30", " 45 ", "0", "1", "99999", "1800", "1801", "abc", "-5", "1.5", "٣٠", "Fri, 01 Jan 2027 00:02:00 GMT", "Thu, 31 Dec 2026 23:00:00 GMT", "Fri, 01 Jan 2027 05:00:00 GMT", "2027-01-01T00:10:00Z", "שלום"];
  for (const v of retry) cases.push({ fn: "retryAfterMs", in: { ...(v === undefined ? {} : { v }), now }, out: retryAfterMs(v, now) });

  const lists: Fare[][] = [
    [],
    [fare({ price: 0 }), fare({ price: -3 }), fare({ price: Number.NaN })],
    [fare({ date: "27-03-12" }), fare({ date: "2027-03-12x" }), fare({ date: "" })],
    [fare({ price: 150, transfers: 1 }), fare({ price: 120, transfers: 1, airline: "FR" }), fare({ price: 200, transfers: 0, airline: "LY" })],
    [fare({ price: 90 }), fare({ price: 80, airline: "W6" }), fare({ price: 85, date: "2027-03-11" })],
    [fare({ price: 90, returnTransfers: 1 }), fare({ price: 95, returnTransfers: 0, airline: "FR" })],
    [fare({ date: "2027-03-20", price: 50 }), fare({ date: "2027-03-02", price: 70, transfers: 2 }), fare({ date: "2027-03-02", price: 60, transfers: 1 })],
    [fare({ price: 100 }), fare({ price: 100, airline: "FR" })],
    [fare({ price: 77, origin: "תל אביב", airline: "אל" }), fare({ price: 66, transfers: 1, date: "2027-04-01" })],
  ];
  for (const l of lists) cases.push({ fn: "bestPerDay", in: l, out: bestPerDay(l) });

  const raws: unknown[] = [
    entry(),
    null,
    "text",
    5,
    [],
    {},
    entry({ price: 0 }),
    entry({ price: "88" }),
    entry({ price: "abc" }),
    entry({ price: null }),
    entry({ price: -1 }),
    entry({ price: true }),
    entry({ departure_at: undefined }),
    entry({ departure_at: "" }),
    entry({ departure_at: 5 }),
    entry({ return_at: "2027-03-20T20:00:00+02:00", return_transfers: 1 }),
    entry({ return_at: "2027-03-20T20:00:00+02:00" }),
    entry({ return_transfers: 2 }),
    entry({ return_at: "2027-03-20T20:00:00+02:00", return_transfers: "" }),
    entry({ return_at: "2027-03-20T20:00:00+02:00", return_transfers: null }),
    entry({ return_at: "2027-03-20T20:00:00+02:00", return_transfers: "0" }),
    entry({ transfers: "2" }),
    entry({ transfers: "" }),
    entry({ transfers: null }),
    entry({ transfers: "x" }),
    entry({ duration_to: undefined, duration: 190 }),
    entry({ duration_to: "", duration: 190 }),
    entry({ duration_to: null, duration: null }),
    entry({ duration_to: 0 }),
    entry({ airline: "LYXYZ", flight_number: "ABCDEFGHIJK" }),
    entry({ airline: undefined, flight_number: undefined }),
    entry({ airline: 12, flight_number: 4.5 }),
    entry({ origin_airport: undefined, destination_airport: undefined }),
    entry({ origin_airport: "", destination_airport: "", origin: "tel", destination: "בית" }),
    entry({ link: "//evil.example/x" }),
    entry({ link: "https://evil.example/x" }),
    entry({ link: "" }),
    entry({ link: "/x?a=1&b=שלום" }),
    entry({ price: 1e21 }),
    entry({ price: 0.1 }),
    entry({ price: 1234567.891 }),
    entry({ airline: "אל על", flight_number: "טיסה" }),
  ];
  for (const r of raws) cases.push({ fn: "parseTravelpayoutsFare", in: r === undefined ? null : r, out: parseTravelpayoutsFare(r) ?? null });

  const rows: Array<{ raw: unknown[]; from: string }> = [
    { raw: [], from: "TLV" },
    { raw: [entry(), entry({ destination: "rom", destination_airport: "CIA", price: 99 }), entry({ destination: "par", destination_airport: "CDG", price: 150 })], from: "TLV" },
    { raw: [entry({ destination: "tlv" }), entry({ destination: "TL" }), entry({ destination: "ABCD" }), entry({ destination: "" , destination_airport: "ath" }), entry({ destination: "אתן" })], from: "TLV" },
    { raw: [entry({ price: 0 }), null, "x", entry({ departure_at: "" }), entry({ destination: "lon", price: 300 })], from: "TLV" },
    { raw: [entry({ destination: "bcn", price: 80 }), entry({ destination: "ath", price: 80 }), entry({ destination: "bcn", price: 80, airline: "VY" })], from: "tlv" },
    { raw: [entry({ destination: "ams", link: undefined }), entry({ destination: "mil", price: 10, link: "/m" })], from: "TLV" },
    { raw: [entry({ destination: "ams", price: 200 }), entry({ destination: "ams", price: 100, date: "x", departure_at: "2027-05-05T10:00:00Z" })], from: "TLV" },
  ];
  for (const r of rows) cases.push({ fn: "cheapestPerCity", in: r, out: cheapestPerCity(r.raw, r.from) });

  const month = { from: "TLV", to: "ROM", month: "2027-03", currency: "USD" };
  const good = { success: true, data: [entry(), entry({ price: 90, departure_at: "2027-03-12T09:00:00+02:00", transfers: 1 }), entry({ price: 0 }), entry({ departure_at: "2027-03-13T09:00:00+02:00", price: 70, return_at: "2027-03-20T10:00:00+02:00", return_transfers: 0 })] };
  const sources: Array<{ kind: "month" | "pairs" | "anywhere"; token: string; q: Record<string, unknown>; status: number; retryAfter?: string | null; body: unknown; now: number }> = [
    { kind: "month", token: "tok", q: month, status: 200, body: good, now },
    { kind: "pairs", token: "tok", q: month, status: 200, body: good, now },
    { kind: "pairs", token: "tok", q: { ...month, returnMonth: "2027-04", currency: "EUR" }, status: 200, body: good, now },
    { kind: "month", token: "tok", q: { ...month, from: "תל", to: "a b&c=d", currency: "ILS" }, status: 200, body: { data: [] }, now },
    { kind: "month", token: "tok", q: month, status: 200, body: { success: true }, now },
    { kind: "month", token: "tok", q: month, status: 200, body: { success: true, data: "x" }, now },
    { kind: "month", token: "tok", q: month, status: 200, body: "<html>", now },
    { kind: "month", token: "tok", q: month, status: 200, body: null, now },
    { kind: "month", token: "tok", q: month, status: 200, body: { success: false, error: "bad route" }, now },
    { kind: "month", token: "tok", q: month, status: 200, body: { success: false }, now },
    { kind: "month", token: "tok", q: month, status: 200, body: { success: false, error: "x".repeat(300) }, now },
    { kind: "month", token: "tok", q: month, status: 200, body: { success: false, error: 42 }, now },
    { kind: "month", token: "tok", q: month, status: 429, retryAfter: "120", body: {}, now },
    { kind: "month", token: "tok", q: month, status: 429, body: {}, now },
    { kind: "pairs", token: "tok", q: month, status: 429, retryAfter: "9999999", body: {}, now },
    { kind: "pairs", token: "tok", q: month, status: 429, retryAfter: "Fri, 01 Jan 2027 00:00:30 GMT", body: {}, now },
    { kind: "anywhere", token: "tok", q: { from: "TLV", currency: "USD" }, status: 429, retryAfter: "0", body: {}, now },
    { kind: "month", token: "tok", q: month, status: 401, body: {}, now },
    { kind: "month", token: "tok", q: month, status: 403, body: {}, now },
    { kind: "month", token: "tok", q: month, status: 500, body: {}, now },
    { kind: "month", token: "tok", q: month, status: 404, body: {}, now },
    { kind: "anywhere", token: "tok", q: { from: "TLV", currency: "USD" }, status: 200, body: { success: true, data: [entry(), entry({ destination: "par", price: 50 }), entry({ destination: "tlv" })] }, now },
    { kind: "anywhere", token: "tok", q: { from: "TLV", month: "2027-06", currency: "Eur" }, status: 200, body: { success: true, data: [entry({ destination: "אתן" })] }, now },
    { kind: "anywhere", token: "tok", q: { from: "TLV", month: "", currency: "USD" }, status: 200, body: { data: [] }, now },
    { kind: "month", token: "tok/ש", q: month, status: 200, body: { data: [] }, now },
  ];
  for (const s of sources) cases.push({ fn: "travelpayouts", in: s, out: await run(s) });
  return cases;
}

test("flights part 1: golden cases for the Rust port", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_flights", cases);
  const want = readGolden("travel_flights") as unknown[];
  assert.deepEqual(want.map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
