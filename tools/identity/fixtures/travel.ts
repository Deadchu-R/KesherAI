/**
 * SD6.1 (docs/RUST_TASKS.md): a recording of the travel price watches and exchange rates as the TypeScript does them
 * today, over saved answers: the shekel rate table and the dollar one, their ages, flight and stay prices in shekels,
 * watches that look, alert, fail, repeat on a schedule and end, their routes and chat tools. Made-up keys and prices,
 * the recording's own clock, a temporary folder, a stand-in for the network.
 *
 * Writes `travel.jsonl`; `packages/core/src/travel.scenarios.test.ts` holds it to the TypeScript. One line per story:
 * each step with what was asked, what came back, the requests made and the notices sent, then the files left. Ids are
 * counted. The time zone is UTC.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/travel.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The clock and the local time zone, new random ids.
 * - HTTP to the Bank of Israel, the European Central Bank, Amadeus, Duffel and Travelpayouts.
 * - The rate, fare and watch files (read, replace); the phone notice; the settings (read, save).
 */
import { mock } from "node:test";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 8, 0, 0);
const HOUR = 3_600_000;
let made = 0;
const crypto = createRequire(import.meta.url)("node:crypto") as Record<string, unknown>;
crypto.randomUUID = () => `${(++made).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
syncBuiltinESMExports();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });

const { buildTravel } = await import("../../../packages/core/src/travel/index.js");
const { travelTools } = await import("../../../packages/core/src/travel/tools.js");
const { travelRoutes } = await import("../../../packages/core/src/routes/travel.js");

// ---------- the saved answers ----------

let usd = 3.6;
const boi = () => ({ exchangeRates: [
  { key: "USD", currentExchangeRate: usd, unit: 1, lastUpdate: "2026-12-27T12:00:00Z" },
  { key: "EUR", currentExchangeRate: 3.9, unit: 1, lastUpdate: "2026-12-26T12:00:00Z" },
  { key: "JPY", currentExchangeRate: 2.4, unit: 100 },
  { key: "bad", currentExchangeRate: 1 },
  { key: "GBP", currentExchangeRate: 0 },
] });
const ECB = "<gesmes><Cube><Cube time='2026-12-24'><Cube currency='USD' rate='1.10'/><Cube currency='ILS' rate='4.07'/><Cube currency='JPY' rate='165.0'/></Cube></Cube></gesmes>";
let fare = 300;
const offer = (id: string, airline: string, total: number) => ({ id, validatingAirlineCodes: [airline], price: { currency: "EUR", grandTotal: total.toFixed(2) }, itineraries: [{ duration: "PT4H", segments: [{ departure: { at: "2027-03-12T06:10:00" }, arrival: { at: "2027-03-12T09:05:00" }, carrierCode: airline }] }] });
/** What each service answers now: a number is a refusal with that status. */
let answers: Record<string, "ok" | "empty" | number> = {};
const SERVICES: Array<[string, string, () => unknown, () => unknown]> = [
  ["boi", "boi.org.il", boi, () => ({ exchangeRates: [] })],
  ["ecb", "ecb.europa.eu", () => ECB, () => "<gesmes/>"],
  ["token", "/oauth2/token", () => ({ access_token: "example-token", expires_in: 1799 }), () => ({})],
  ["amadeus", "/v2/shopping/flight-offers", () => ({ data: [offer("1", "LY", fare + 40), offer("2", "AZ", fare)], dictionaries: { carriers: { LY: "EL AL", AZ: "ITA AIRWAYS" } } }), () => ({ data: [] })],
  ["city", "/locations/cities", () => ({ data: [{ iataCode: "ROM" }] }), () => ({ data: [] })],
  ["hotels", "/hotels/by-city", () => ({ data: [{ hotelId: "H1" }] }), () => ({ data: [] })],
  ["stays", "/v3/shopping/hotel-offers", () => ({ data: [{ hotel: { hotelId: "H1", name: "EXAMPLE HOTEL" }, offers: [{ id: "o1", price: { currency: "EUR", total: String(fare * 2) } }] }] }), () => ({ data: [] })],
  ["duffel", "/air/offer_requests", () => ({ data: { offers: [{ id: "off_1", total_amount: String(fare + 100), total_currency: "USD", owner: { iata_code: "W6", name: "Wizz Air" }, slices: [{ duration: "PT5H", segments: [{ departing_at: "2027-03-12T02:00:00", arriving_at: "2027-03-12T05:00:00" }] }] }] } }), () => ({ data: { offers: [] } })],
  ["travelpayouts", "api.travelpayouts.com", () => ({ success: true, data: [{ price: 250, airline: "W6", flight_number: 1, departure_at: "2027-03-12T02:00:00", transfers: 0 }] }), () => ({ success: true, data: [] })],
];
let calls: unknown[] = [];
const http = async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
  calls.push({ url, ...(init?.method ? { method: init.method } : {}), ...(init?.headers ? { headers: init.headers } : {}), ...(init?.body ? { body: init.body } : {}) });
  const found = SERVICES.find(([, part]) => url.includes(part));
  const how = found ? (answers[found[0]] ?? "ok") : 404;
  const status = typeof how === "number" ? how : 200;
  const body = typeof how === "number" ? {} : how === "ok" ? found![2]() : found![3]();
  return { ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
};

// ---------- the stories ----------

const top = await mkdtemp(join(tmpdir(), "travel-"));
const lines: Obj[] = [];
let steps: unknown[] = [];
let notices: unknown[] = [];
const plain = (v: unknown) => (v === undefined ? null : (JSON.parse(JSON.stringify(v)) as unknown));
async function step(what: unknown, act: () => unknown, at?: number): Promise<unknown> {
  mock.timers.setTime(at ?? Date.now() + 1000);
  let result: unknown;
  try {
    result = await act();
  } catch (e) {
    result = { error: (e as Error).message };
  }
  steps.push({ at: new Date().toISOString(), what, result: plain(result), ...(calls.length ? { calls: calls.splice(0) } : {}), ...(notices.length ? { notices: notices.splice(0) } : {}) });
  return result;
}

const KEYS = { amadeusKey: "example-key", amadeusSecret: "example-secret" };
let config: Obj = {};
let dir = "";
let travel: ReturnType<typeof buildTravel>;
const open = () => (travel = buildTravel(dir, () => config as never, async (title, body) => void notices.push({ title, body }), http as never));
async function story(name: string, settings: Obj, run: () => Promise<void>): Promise<void> {
  mock.timers.setTime(T0);
  made = 0;
  steps = [];
  calls = [];
  notices = [];
  answers = {};
  usd = 3.6;
  fare = 300;
  config = { amadeusHost: "test", origin: "TLV", everyHours: 6, dropPercent: 8, dropShekel: 150, ...settings };
  dir = join(top, `story${lines.length + 1}`);
  await mkdir(dir, { recursive: true });
  open();
  await run();
  const files: Obj = {};
  for (const f of (await readdir(dir).catch(() => [] as string[])).sort()) files[f] = JSON.parse(await readFile(join(dir, f), "utf8")) as unknown;
  lines.push({ name, steps, files });
}

await story("exchange rates", {}, async () => {
  const rates = () => travel.service.rates;
  for (const [amount, currency] of [[100, "eur"], [100, "JPY"], [10, "ILS"], [10.6, "NIS"], [1, "GBP"], [99.9, "USD"]] as const) await step(["shekels", amount, currency], () => rates().toIls(amount, currency));
  usd = 4;
  await step("23 hours later, the same table", () => rates().toIls(100, "USD"), T0 + 23 * HOUR);
  await step("a new run reads the file", () => (open(), rates().toIls(100, "USD")));
  answers = { boi: 503 };
  await step("the bank fails: the old table", () => rates().toIls(100, "USD"), T0 + 25 * HOUR);
  answers = { boi: "empty" };
  await step("an empty answer: still the old one", () => rates().toIls(100, "USD"), T0 + 26 * HOUR);
  answers = {};
  await step("the bank is back", () => rates().toIls(100, "USD"), T0 + 27 * HOUR);
  answers = { boi: 500, ecb: 500 };
  await step("no table at all", async () => (await rm(join(dir, "travel-rates.json")), open(), rates().toIls(1, "USD")));
});

await story("flight and stay prices in shekels", { ...KEYS, duffelToken: "example-duffel" }, async () => {
  const [flights, stays] = ["travel_search_flights", "travel_search_stays"].map((n) => travelTools(travel).find((t) => t.spec.name === n)!);
  const ctx = () => ({ signal: new AbortController().signal, callId: "c1" }) as never;
  const q = { to: "fco", depart: "2027-03-12", return: "2027-03-19", adults: 2, child_ages: [8], cabin: "business" };
  await step(["tool travel_search_flights", q], () => flights!.run(q, ctx()));
  answers = { duffel: 500 };
  await step("one service fails", () => travel.service.searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" }));
  answers = { token: 401 };
  await step("a refused key", () => (open(), travel.service.searchFlights({ from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" })));
  answers = {};
  const s = { city: "Rome", checkin: "2027-03-12", checkout: "2027-03-19" };
  await step(["tool travel_search_stays", s], () => stays!.run(s, ctx()));
  for (const bad of [{ to: "Rome", depart: "2027-03-12" }, { to: "TLV", depart: "2027-03-12" }, { to: "FCO", depart: "2026-01-01" }, { to: "FCO", depart: "2027-03-12", return: "2027-03-01" }]) await step(["tool travel_search_flights", bad], () => flights!.run(bad, ctx()));
  await step(["tool travel_search_stays", { city: "" }], () => stays!.run({ city: "" }, ctx()));
});

await story("watches that look and alert", KEYS, async () => {
  const tool = (name: string) => travelTools(travel).find((t) => t.spec.name === name)!;
  const use = (name: string, input: Obj, at?: number) =>
    step([`tool ${name}`, input], async () => {
      const out = await tool(name).run(input, {} as never);
      // The new watch is looked at without the tool waiting for it.
      do await new Promise((r) => setImmediate(r));
      while ((travel.watches as unknown as { busy: boolean }).busy);
      return out;
    }, at);
  const poll = (what: string, hours: number) => step(what, async () => ({ looked: await travel.watches.pollDue(), watches: await travel.watches.all() }), T0 + hours * HOUR);
  await use("travel_watches", {});
  await use("travel_watch", { to: "FCO", depart: "2027-03-12", return: "2027-03-19" });
  await use("travel_watch", { kind: "stay", city: "Rome", checkin: "2027-03-12", checkout: "2027-03-19", max_price_ils: 2000 });
  await poll("too soon to look again", 3);
  fare = 295;
  await poll("a small drop says nothing", 7);
  fare = 240;
  await poll("a large drop, and a price under the limit", 14);
  fare = 150;
  await poll("one notice a day", 21);
  fare = 100;
  await poll("the next day", 28);
  answers = { amadeus: 500, hotels: "empty" };
  await poll("errors are kept", 35);
  answers = {};
  await use("travel_watches", { action: "pause", id: "00000001" });
  await poll("a paused one is skipped", 42);
  await use("travel_watches", { action: "resume", id: "00000001" });
  await use("travel_watches", { action: "rename", id: "00000001" });
  await use("travel_watches", { action: "delete", id: "nothing" });
  await use("travel_watches", { action: "list" });
  for (let i = 0; i < 4; i++) await step("look now", async () => (await travel.watches.runNow("00000001"), (await travel.watches.all())[0]), T0 + 50 * HOUR + i * 60_000);
  await poll("four looks a day at most", 57);
  await step("after the trip", async () => ({ looked: await travel.watches.pollDue(), watches: (await travel.watches.all()).map((w) => ({ id: w.id, expired: !!w.expired })) }), Date.UTC(2027, 2, 13));
  for (let i = 0; i < 10; i++) await travel.watches.add("flight", { from: "TLV", to: "ATH", depart: "2027-05-01", adults: 1, cabin: "economy" });
  await step("no more than ten", () => travel.watches.add("flight", { from: "TLV", to: "ATH", depart: "2027-05-01", adults: 1, cabin: "economy" }));
  await step("run a missing one", () => travel.watches.runNow("nothing"));
});

await story("watches on a schedule", KEYS, async () => {
  const query = { from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" as const };
  const all = () => travel.watches.all();
  for (const bad of [{ when: "sometimes" }, { when: "once 2027-01-01 10:00" }, { when: "every 2 hours", until: "2026-01-01" }]) await step(["track", bad], () => travel.watches.track({ kind: "flight", query, ...bad }));
  await step("track every 2 hours", () => travel.watches.track({ kind: "flight", query, when: "every 2 hours", until: "2026-12-30", maxIls: 1500, dropPercent: 20, title: "Rome in March", savedId: "s1" }));
  await step("track daily", () => travel.watches.track({ kind: "flight", query, when: "daily 09:30" }));
  const look = (what: string, at: number) => step(what, async () => ({ looked: await travel.watches.pollDue(), watches: await all() }), at);
  await look("the first look is at once, under the limit", T0 + 60_000);
  await look("half an hour on", T0 + HOUR / 2);
  fare = 280;
  await look("under its own percent: nothing", T0 + 2 * HOUR + 60_000);
  fare = 150;
  await look("half the price", T0 + 4 * HOUR + 120_000);
  await step("rename", () => travel.watches.setTitle("00000001", "  Spring  "));
  await step("clear the name", () => travel.watches.setTitle("00000002", " "));
  await step("new schedule", () => travel.watches.reschedule("00000002", "weekly mon 10:00", "2027-01-31"));
  await step("a bad one", () => travel.watches.reschedule("00000002", "daily 25:00"));
  await step("no last day", () => travel.watches.reschedule("00000002", "weekdays 08:00", ""));
  await step("a missing one", () => travel.watches.reschedule("nothing", "daily 08:00"));
  await look("after its last day", Date.UTC(2026, 11, 31, 9));
  await step("back with a new last day", () => travel.watches.reschedule("00000001", "every 6 hours", "2027-01-05"));
});

await story("a watch with only the fare calendar, and no key", { travelpayoutsToken: "example-tp-token" }, async () => {
  const query = { from: "TLV", to: "FCO", depart: "2027-03-12", adults: 2, cabin: "economy" as const };
  const look = (what: string, hours: number) => step(what, async () => ({ looked: await travel.watches.pollDue(), watches: await travel.watches.all() }), T0 + hours * HOUR);
  await travel.watches.add("flight", query);
  await travel.watches.add("stay", { city: "Rome", checkin: "2027-03-12", checkout: "2027-03-19", guests: 2 });
  await look("the calendar's fare", 0);
  answers = { travelpayouts: "empty" };
  open();
  await look("no fare yet", 7);
  config = { ...config, travelpayoutsToken: undefined };
  await look("no key at all", 14);
});

await story("the settings page", { ...KEYS }, async () => {
  const app = Fastify();
  const services = { get config() { return { travel: config }; }, saveConfig: async () => void calls.push({ saved: config }) };
  Object.defineProperty(services, "config", { get: () => ({ get travel() { return config; }, set travel(v: Obj) { config = v; } }) });
  await travelRoutes(app as never, services as never, travel.watches, travel.service.rates);
  const go = (method: string, url: string, body?: unknown, remoteAddress?: string) =>
    step([method, url, body ?? null, ...(remoteAddress ? [remoteAddress] : [])], async () => {
      const res = await app.inject({ method: method as "GET", url, ...(body === undefined ? {} : { payload: body as Obj }), ...(remoteAddress ? { remoteAddress } : {}) });
      return { status: res.statusCode, body: res.json() as unknown };
    });
  await travel.watches.add("flight", { from: "TLV", to: "FCO", depart: "2027-03-12", adults: 1, cabin: "economy" }, 1400);
  await travel.watches.pollDue();
  calls = [];
  await go("GET", "/api/travel");
  await go("PUT", "/api/travel", { origin: " ath ", everyHours: 12.4, dropPercent: 5.5, dropShekel: "200", amadeusHost: "production", amadeusKey: "", duffelToken: " example-duffel " });
  for (const bad of [{ origin: "Athens" }, { everyHours: 0 }, { dropShekel: 5 }, { amadeusHost: "other" }, { amadeusKey: "two words" }]) await go("PUT", "/api/travel", bad);
  await go("PUT", "/api/travel", { origin: "TLV" }, "192.0.2.7");
  await go("PUT", "/api/travel/key", { provider: "travelpayouts", key: "example-tp-token" });
  await go("PUT", "/api/travel/key", { provider: "travelpayouts", key: "short" });
  await go("PUT", "/api/travel/key", { provider: "other", key: "example-tp-token" });
  await go("PUT", "/api/travel/key", { provider: "travelpayouts", key: null });
  await go("POST", "/api/travel/watches/00000001/pause");
  await go("POST", "/api/travel/watches/00000001/resume");
  await go("POST", "/api/travel/watches/00000001/delete");
  await go("POST", "/api/travel/watches/nothing/pause");
  await go("GET", "/api/travel");
  await go("DELETE", "/api/travel/watches/00000001");
  await go("DELETE", "/api/travel/watches/00000001");
  await app.close();
});

mock.timers.reset();
await rm(top, { recursive: true, force: true });
writeGolden("travel", lines);
process.exit(0);
