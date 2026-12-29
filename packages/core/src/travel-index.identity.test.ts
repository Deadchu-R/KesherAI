/**
 * Golden cases for the Rust port of `travel/index.ts` (card R174): `realFetch` and `buildTravel` (its files, the
 * watches' rule, the price source's token, the shekel conversion and the watch price lookup). Made-up data only; no
 * network. `KESHER_GOLDEN_WRITE=1` writes apps/kesherd/crates/kesher-core/tests/fixtures/travel_index.jsonl.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";
import { buildTravel, realFetch } from "./travel/index.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

async function fetchCase(url: string, init: Record<string, unknown> | null, ownSignal: boolean) {
  const realGlobal = globalThis.fetch;
  const realTimeout = AbortSignal.timeout;
  let timeout: number | null = null;
  let seen: Any;
  const own = new AbortController().signal;
  globalThis.fetch = (async (u: string, i: Any) => ((seen = { url: u, init: i }), { ok: true, status: 200 })) as Any;
  AbortSignal.timeout = (ms: number) => ((timeout = ms), new AbortController().signal);
  try {
    await realFetch(url, init === null && !ownSignal ? undefined : ({ ...init, ...(ownSignal ? { signal: own } : {}) } as Any));
  } finally {
    globalThis.fetch = realGlobal;
    AbortSignal.timeout = realTimeout;
  }
  const { signal, ...rest } = seen.init;
  assert.equal(signal === own, ownSignal);
  return { fn: "fetch", in: { url, init, ownSignal }, out: { url: seen.url, init: rest, timeout } };
}

const parts = (settings: Any) => buildTravel("data", () => settings, async () => {}, async () => assert.fail("no network")) as Any;

function filesCase() {
  const p = parts({});
  const out = [p.service.rates.file, p.watches.file, p.flights.rates.file, p.flights.store.file, p.places.file, p.geocoder.file, p.saved.file];
  return { fn: "files", in: null, out: out.map((f: string) => basename(f)) };
}

const ruleCase = (settings: Any) => ({ fn: "rule", in: settings, out: parts(settings).watches.deps.rule() });
const tokenCase = (settings: Any) => ({ fn: "token", in: settings, out: parts(settings).flights.hasKey() });

/** Rates by currency; a missing one is unknown, "throw" fails. */
function usdTo(rates: Record<string, number | "throw">, asked: unknown[]) {
  return async (currency: string) => {
    asked.push(["usd", currency]);
    const rate = rates[currency];
    if (rate === "throw") throw new Error("no rates");
    return rate === undefined ? undefined : { rate, date: "2027-01-01", stale: false };
  };
}

async function ilsCase(amount: number, currency: string, rates: Record<string, number | "throw">) {
  const p = parts({});
  const asked: unknown[] = [];
  p.flights.rates.usdTo = usdTo(rates, asked);
  const out = await p.saved.toIls(amount, currency).then((ils: number | undefined) => ({ ils: ils ?? null }), (e: Error) => ({ error: e.message }));
  return { fn: "ils", in: { amount, currency, rates }, out: { asked, ...out } };
}

interface Lookup {
  watch: Any;
  result?: Any;
  hasKey?: boolean;
  fares?: Any[] | "throw";
  rates?: Record<string, number | "throw">;
}

async function priceCase(input: Lookup) {
  const p = parts({});
  const asked: unknown[] = [];
  const search = (kind: string) => async (q: unknown) => {
    asked.push([kind, q]);
    if (input.result === undefined) throw new Error("search failed");
    return input.result;
  };
  p.service.searchFlights = search("flights");
  p.service.searchStays = search("stays");
  p.flights.hasKey = () => (asked.push(["key"]), input.hasKey ?? false);
  p.flights.exact = async (q: unknown) => {
    asked.push(["exact", q]);
    if (input.fares === "throw") throw new Error("limited");
    return input.fares ?? [];
  };
  p.flights.rates.usdTo = usdTo(input.rates ?? {}, asked);
  const out = await p.watches.deps.price(input.watch).then((r: unknown) => ({ result: r }), (e: Error) => ({ error: e.message }));
  return { fn: "price", in: input, out: { asked, ...out } };
}

async function build() {
  const cases: unknown[] = [];
  for (const [url, init, own] of [
    ["https://example.invalid/a", null, false],
    ["https://example.invalid/a", {}, false],
    ["", { method: "POST", headers: { Accept: "application/json" }, body: "שלום" }, false],
    ["https://example.invalid/b", { method: "GET" }, true],
    ["https://example.invalid/b", null, true],
  ] as const)
    cases.push(await fetchCase(url, init as Record<string, unknown> | null, own));

  cases.push(filesCase());

  for (const s of [{ dropPercent: 8, dropShekel: 150, everyHours: 6 }, {}, { dropPercent: "8", dropShekel: null, everyHours: 0, other: 1 }, { everyHours: 1.5 }]) cases.push(ruleCase(s));
  for (const t of [undefined, "", "made-up-token", "אסימון", null, 0, 5, false, [], {}]) cases.push(tokenCase(t === undefined ? {} : { travelpayoutsToken: t }));

  for (const amount of [0, 100, 12.34, -5])
    for (const currency of ["USD", "EUR", "ILS", "XXX", "usd", "", "שקל"]) cases.push(await ilsCase(amount, currency, { ILS: 3.6, EUR: 0.9, XXX: 0 }));
  cases.push(await ilsCase(10, "EUR", { EUR: 0.9 }));
  cases.push(await ilsCase(10, "EUR", { ILS: 3.6 }));
  cases.push(await ilsCase(10, "GBP", { ILS: 3.6, GBP: -1 }));
  cases.push(await ilsCase(10, "EUR", { ILS: "throw", EUR: 0.9 }));
  cases.push(await ilsCase(10, "EUR", { ILS: 3.6, EUR: "throw" }));
  cases.push(await ilsCase(10, "USD", { ILS: 3.6, USD: "throw" }));

  const flight = { kind: "flight", query: { from: "TLV", to: "FCO", depart: "2027-03-12", adults: 2, cabin: "economy" } };
  const round = { kind: "flight", query: { ...flight.query, return: "2027-03-19", childAges: [1, 2, 8] } };
  const stay = { kind: "stay", query: { city: "רומא", checkin: "2027-03-12", checkout: "2027-03-15", guests: 2 } };
  const none = { offers: [], errors: [], noKey: true };
  const empty = { offers: [], errors: [], noKey: false };
  const fare = { price: 101.25, airline: "W6" };
  const rates = { ILS: 3.6 };
  const offers = { offers: [{ airline: "XX", airlineName: "No Shekel", price: 1 }, { airline: "LY", airlineName: "אל על", ils: 1380 }, { airline: "IZ", airlineName: "Arkia", ils: 1500 }], errors: ["x"], noKey: false };
  const lookups: Lookup[] = [
    { watch: flight, result: offers },
    { watch: flight, result: offers, hasKey: true, fares: [fare], rates },
    { watch: stay, result: { offers: [{ name: "מלון לדוגמה", ils: 900 }], errors: [], noKey: false } },
    { watch: stay, result: { offers: [{ ils: 900 }], errors: [], noKey: false } },
    { watch: stay, result: { offers: [{ name: "", ils: 0 }], errors: [], noKey: false } },
    { watch: flight, result: { offers: [{ airlineName: "Only Name", ils: null }], errors: [], noKey: false } },
    { watch: flight, result: empty },
    { watch: flight, result: { offers: [], errors: ["Amadeus: the search failed.", "second"], noKey: false } },
    { watch: flight, result: { offers: [], errors: [""], noKey: false } },
    { watch: flight, result: { offers: [{ airline: "LY", price: 3 }], errors: [], noKey: false } },
    { watch: flight, result: none },
    { watch: flight, result: { ...offers, noKey: true } },
    { watch: stay, result: none, hasKey: true },
    { watch: stay, result: empty, hasKey: true, fares: [fare], rates },
    { watch: flight, result: none, hasKey: true },
    { watch: flight, result: empty, hasKey: true },
    { watch: flight, result: none, hasKey: true, fares: "throw" },
    { watch: flight, result: none, hasKey: true, fares: [fare] },
    { watch: flight, result: none, hasKey: true, fares: [fare], rates: { ILS: "throw" } },
    { watch: flight, result: none, hasKey: true, fares: [fare, { price: 1, airline: "FR" }], rates },
    { watch: round, result: none, hasKey: true, fares: [fare], rates },
    { watch: round, result: empty, hasKey: true, fares: [{ price: 12.5 }], rates: { ILS: 1 } },
    { watch: { kind: "flight", query: { ...flight.query, adults: 0, return: "" } }, result: none, hasKey: true, fares: [{ price: 50, airline: "אל על" }], rates },
    { watch: { kind: "flight", query: {} }, result: none, hasKey: true, fares: [fare], rates },
    { watch: flight },
    { watch: stay },
  ];
  for (const l of lookups) cases.push(await priceCase(l));
  return cases;
}

test("travel_index: the TypeScript gives the golden cases", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_index", cases);
  assert.deepEqual(
    readGolden("travel_index").map((c) => JSON.stringify(c)),
    cases.map((c) => JSON.stringify(c)),
  );
});
