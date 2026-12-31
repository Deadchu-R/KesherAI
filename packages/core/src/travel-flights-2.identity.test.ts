import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
// @ts-expect-error: a plain .mjs helper without types.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  ECB_STALE_MAX_MS,
  ECB_TTL_MS,
  ECB_URL,
  EcbRates,
  FLIGHTS_CACHE_MAX,
  FLIGHTS_TTL_MS,
  FlightPricesService,
  FlightPriceStore,
  mayLeave,
  mayReturn,
  nextMonth,
  parseEcb,
  RateLimitedError,
  type Fare,
  type FlightPrices,
  type FlightPricesQuery,
  type MonthQuery,
} from "./travel/flights.js";

const now = 2_000_000_000_000;
const xml = `<Cube time='2033-05-18'><Cube currency='USD' rate='2'/><Cube currency="ILS" rate="8"/>`;

const route = { from: "XAA", to: "XBB", month: "2033-05" };
const depart = "2033-05-20";
const back = "2033-05-23";

async function outcome(action: () => Promise<unknown>) {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {
      ...("code" in error ? { code: error.code } : {}),
      message: error.message,
      ...(error instanceof RateLimitedError ? { retryAfterMs: error.retryAfterMs } : {}),
    };
  }
}

function fakeEcb(body: string, calls: unknown[], fails: () => boolean) {
  return (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, accept: init?.headers?.Accept });
    return { ok: !fails(), text: async () => body };
  }) as ConstructorParameters<typeof EcbRates>[0];
}

async function storeCase(file: string, q: MonthQuery, mode: string) {
  let time = now;
  let count = 0;
  const source: FlightPrices = {
    label: "fake",
    async month() {
      count++;
      if (mode === "cooldown" && count === 2) throw new RateLimitedError(1500);
      return [];
    },
  };
  const clock = () => time;
  let store = new FlightPriceStore(file, clock);
  if (mode === "cap") {
    await writeFile(file, JSON.stringify({ v: 1, entries: {} }));
    for (let i = 0; i <= FLIGHTS_CACHE_MAX; i++) {
      time++;
      await store.month(source, { ...q, to: String(i) });
    }
    const data = JSON.parse(await readFile(file, "utf8")) as { entries: Record<string, unknown> };
    const keys = Object.keys(data.entries);
    return { count, size: keys.length, first: keys[0], last: keys.at(-1) };
  }
  await writeFile(file, JSON.stringify({ v: "1", entries: { [FlightPriceStore.key(q)]: { at: time, fares: [] } } }));
  const results = [await store.month(source, q)];
  store = new FlightPriceStore(file, clock);
  time += FLIGHTS_TTL_MS - 1;
  results.push(await store.month(source, q));
  time++;
  results.push(await store.month(source, q));
  const cooldown = store.cooldownLeft();
  const miss = await outcome(() => store.month(source, { ...q, currency: "EUR" }));
  time += 1500;
  results.push(await store.month(source, q));
  return { results, cooldown, miss, count };
}

async function ecbCase(file: string, body: string) {
  let time = now;
  let fail = false;
  const calls: unknown[] = [];
  const http = fakeEcb(body, calls, () => fail);
  await writeFile(file, JSON.stringify({ date: depart, fetchedAt: "wrong type", rates: { USD: 2, ILS: 10 } }));
  let rates = new EcbRates(http, file, () => time);
  const results = [await rates.usdTo("USD"), await rates.usdTo("ils")];
  rates = new EcbRates(http, file, () => time);
  fail = true;
  time += ECB_TTL_MS - 1;
  results.push(await rates.usdTo("EUR"), await rates.usdTo("שלום"));
  time++;
  results.push(await rates.usdTo("ILS"));
  time = now + ECB_STALE_MAX_MS;
  results.push(await rates.usdTo("ILS"));
  return { results, calls };
}

async function serviceCase(q: FlightPricesQuery, mode: string, body: string, fare: Fare) {
  const calls: unknown[] = [];
  const httpCalls: unknown[] = [];
  const source: FlightPrices = {
    label: "fake",
    async month(query) {
      calls.push({ month: query });
      if (mode === "failure" || (mode === "hub" && query.from === "XHH" && query.month !== q.month)) throw new Error("fake failure");
      if (mode === "hub" && query.to === "XHH") return [{ ...fare, price: 14, destination: "XHH" }];
      if (mode === "hub" && query.from === "XHH") return [{ ...fare, price: 15, origin: "XHH", departAt: `${fare.date}T20:00:00Z` }];
      if (mode === "grid-search" && !query.returnMonth) return [];
      if (mode === "next" && query.month === q.month) return [];
      return query.from === q.from ? [fare] : [];
    },
    ...(mode === "grid" || mode === "grid-search" || mode === "exact" ? {
      async pairs(query: MonthQuery) {
        calls.push({ pairs: query });
        return [fare];
      },
    } : {}),
    ...(mode === "anywhere" ? {
      async anywhere(query: { from: string; month?: string; currency: string }) {
        calls.push({ anywhere: query });
        return [];
      },
    } : {}),
  };
  const clock = () => now;
  const service = new FlightPricesService(() => mode === "no-key" ? undefined : source,
    new FlightPriceStore(undefined, clock), new EcbRates(fakeEcb(body, httpCalls, () => false), undefined, clock));
  const hasKey = service.hasKey();
  const result = await outcome(async () => {
    if (mode === "anywhere" || mode === "unsupported") return service.anywhere(q);
    if (mode === "grid") return service.grid({ ...q, depart: q.depart!, back: q.back!, spread: 1 });
    if (mode === "exact") {
      const exact = { ...q, depart: q.depart!, ...(q.back ? { return: q.back } : {}) };
      return [await service.exact(exact), await service.exact(exact)];
    }
    return service.search(q);
  });
  return { hasKey, result, calls, httpCalls };
}

async function build(file: string) {
  const cases: Array<{ fn: string; in: unknown; out: unknown }> = [];
  cases.push({ fn: "constants", in: null, out: { FLIGHTS_CACHE_MAX, ECB_URL, ECB_TTL_MS, ECB_STALE_MAX_MS } });
  const documents = [
    xml, "", "שלום", "<Cube time='2033-05-18'><Cube currency='USD' rate='.'/>",
    xml.replace("rate='2'", "rate='0'") + ` currency='ILS'\u00a0rate='6'`,
    xml.replace("2033-05-18", "2033-5-18"),
    `time='2033-05-18' currency='USD' rate='2' currency='EUR' rate='3'`,
  ];
  for (const value of documents) {
    cases.push({ fn: "parseEcb", in: { xml: value, now }, out: parseEcb(value, now) ?? null });
  }
  const limits = { earliest: "2033-05-10", latest: "2033-05-20", latestReturn: "2033-05-18" };
  for (const [date, bounds] of [
    ["", undefined], ["", limits], ["2033-05-09", limits], ["2033-05-10", limits],
    ["2033-05-18", limits], ["2033-05-19", limits], ["2033-05-21", { latest: limits.latest }],
    [undefined, limits], [undefined, { latestReturn: "" }], ["אב", { earliest: "א", latestReturn: "ת" }],
  ] as const) {
    const input = { ...(date === undefined ? {} : { date }), ...(bounds === undefined ? {} : { limits: bounds }) };
    if (date !== undefined) cases.push({ fn: "mayLeave", in: input, out: mayLeave(date, bounds) });
    cases.push({ fn: "mayReturn", in: input, out: mayReturn(date, bounds) });
  }
  for (const month of ["2033-05", "2033-12", "0009-01", "2033-", "2033-13", "", "שלום", "2033-  +2-extra", "2033-0xB"]) {
    cases.push({ fn: "nextMonth", in: month, out: nextMonth(month) });
  }
  for (const q of [{ ...route, currency: "usd" }, { from: "אב", to: "", month: "", returnMonth: "", currency: "ils" }]) {
    cases.push({ fn: "FlightPriceStore.key", in: q, out: FlightPriceStore.key(q) });
  }
  for (const mode of ["cooldown", "cap"]) {
    const q = { ...route, currency: "USD" };
    cases.push({ fn: "FlightPriceStore", in: { q, mode, now }, out: await storeCase(file, q, mode) });
  }
  for (const body of [xml, "שלום"]) {
    cases.push({ fn: "EcbRates", in: { body, now }, out: await ecbCase(file, body) });
  }
  const fare = (date: string, returnDate?: string): Fare => ({
    date, departAt: `${date}T09:00:00Z`,
    ...(returnDate ? { returnDate, returnAt: `${returnDate}T09:00:00Z` } : {}),
    price: 71, airline: "ZZ", flightNumber: "17", transfers: 0, origin: route.from, destination: route.to,
  });
  const services: Array<[string, FlightPricesQuery, string, Fare]> = [
    ["search", { ...route, currency2: "ILS", depart, limits: { earliest: depart } }, xml, fare(depart)],
    ["search", { ...route, currency2: "ILS", depart: "2033-05-21" }, "", fare(depart)],
    ["search", { ...route, returnMonth: route.month, limits: { earliest: depart, latestReturn: back } }, "", fare(depart, back)],
    ["grid-search", {
      ...route, returnMonth: route.month, depart, back, spreadDays: 1,
      limits: { earliest: depart, latest: depart, latestReturn: back },
    }, "", fare(depart, back)],
    ["next", { ...route, limits: { earliest: "2033-06-01" } }, "", fare("2033-06-02")],
    ["next", { ...route, limits: { earliest: "2033-05-22", latest: back } }, "", fare("2033-06-02")],
    ["hub", { ...route, hubs: ["XHH"], currency2: "ILS" }, xml, fare(depart)],
    ["exact", { ...route, depart, back }, "", fare(depart, back)],
    ["anywhere", { ...route, from: "אב", month: "", currency2: "ILS" }, xml, fare(depart)],
    ["unsupported", route, "", fare(depart)],
    ["grid", { ...route, depart, back, currency2: "ILS" }, xml, fare(depart, back)],
    ["failure", route, "", fare(depart)],
    ["no-key", route, "", fare(depart)],
  ];
  for (const [mode, q, body, value] of services) {
    cases.push({ fn: "FlightPricesService", in: { mode, q, body, fare: value, now }, out: await serviceCase(q, mode, body, value) });
  }
  return cases;
}

test("flight caches, ECB rates and service match the Rust fixture", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now });
  await mkdir(".kesher-tmp", { recursive: true });
  const folder = await mkdtemp(join(".kesher-tmp", "flights-2-"));
  const file = join(folder, "cache.json");
  try {
    const cases = await build(file);
    for (const value of cases) {
      const length = JSON.stringify(value).length;
      assert.ok(length <= 2000, `${value.fn} fixture line has ${length} characters`);
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_flights_2", cases);
    assert.equal(JSON.stringify(readGolden("travel_flights_2")), JSON.stringify(cases));
  } finally {
    await rm(file, { force: true });
    await rmdir(folder);
  }
});
