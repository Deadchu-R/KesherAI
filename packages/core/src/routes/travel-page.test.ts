import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import type { AgentTool } from "@kesher/agent";
import { travelPageRoutes, TRAVEL_PAGE_TOOLS } from "./travel-page.js";
import { FLIGHT_PRICES_NO_KEY } from "../travel/tools.js";
import { NO_KEY_TEXT } from "../travel/service.js";
import type { FlightPricesService } from "../travel/flights.js";
import { TravelError } from "../travel/types.js";

/** A fake chat tool that records what it was asked and answers `reply`. */
function fake(name: string, reply: (input: Record<string, unknown>) => { output: string; surface?: { kind: string; data: unknown } }, seen: Array<Record<string, unknown>> = []): AgentTool {
  return { risk: "read", spec: { name, description: name, inputSchema: { type: "object", properties: {} } }, async run(input) { seen.push(input); return reply(input); } };
}

async function app(tools: AgentTool[]) {
  const a = Fastify();
  travelPageRoutes(a, () => tools);
  await a.ready();
  return a;
}

test("travel page: each tab runs its own chat tool with the body as input and returns the text and the surface data", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const a = await app([fake("stay_search", () => ({ output: "Stays in Rome", surface: { kind: "stays", data: { n: 1 } } }), seen), fake("tour_search", () => ({ output: "Tours" }))]);
  const r = await a.inject({ method: "POST", url: "/api/travel/search/stays", payload: { city: "Rome", checkin: "2027-03-01", checkout: "2027-03-04" } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { output: "Stays in Rome", surface: { kind: "stays", data: { n: 1 } } });
  assert.deepEqual(seen, [{ city: "Rome", checkin: "2027-03-01", checkout: "2027-03-04" }]);
  // No surface data: the answer has none either.
  assert.deepEqual((await a.inject({ method: "POST", url: "/api/travel/search/tours", payload: { city: "Rome" } })).json(), { output: "Tours" });
});

test("travel page: a refused input is a 400 with the tool's line, a missing key is a 409 with code no-key", async () => {
  const a = await app([
    fake("stay_search", () => ({ output: "Error: city is required." })),
    fake("flight_prices", () => ({ output: FLIGHT_PRICES_NO_KEY })),
    fake("travel_search_flights", () => ({ output: NO_KEY_TEXT })),
  ]);
  const bad = await a.inject({ method: "POST", url: "/api/travel/search/stays", payload: {} });
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(bad.json(), { error: "city is required." });
  for (const tab of ["flight-prices", "flights"]) {
    const r = await a.inject({ method: "POST", url: `/api/travel/search/${tab}`, payload: { to: "ROM" } });
    assert.equal(r.statusCode, 409, tab);
    assert.equal((r.json() as { code: string }).code, "no-key");
  }
});

test("travel page: only the listed tabs run, an absent tool is a 404, and a body that is not an object becomes {}", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const a = await app([fake("travel_watches", () => ({ output: "x" })), fake("trip_from_link", () => ({ output: "Places" }), seen)]);
  // A tool's own name is not a tab, and neither is anything outside the list (the chat's other tools stay out).
  assert.equal((await a.inject({ method: "POST", url: "/api/travel/search/travel_watches", payload: {} })).statusCode, 404);
  assert.equal((await a.inject({ method: "POST", url: "/api/travel/search/constructor", payload: {} })).statusCode, 404);
  // A listed tab whose tool is not offered (no month prices service).
  assert.equal((await a.inject({ method: "POST", url: "/api/travel/search/flight-prices", payload: {} })).statusCode, 404);
  const r = await a.inject({ method: "POST", url: "/api/travel/search/link", headers: { "content-type": "application/json" }, payload: "[1]" });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(seen, [{}]);
});

test("travel page: the tabs map to the chat's tool names", () => {
  assert.deepEqual(Object.values(TRAVEL_PAGE_TOOLS).sort(), ["flight_prices", "stay_search", "tour_search", "travel_search_flights", "travel_watch", "trip_from_link"]);
});

/** A fake month prices service that records what the grid route asked of it. */
function fakeFlights(over: { key?: boolean; fail?: Error } = {}): { svc: FlightPricesService; asked: unknown[] } {
  const asked: unknown[] = [];
  const svc = {
    hasKey: () => over.key !== false,
    async grid(g: unknown) {
      asked.push(g);
      if (over.fail) throw over.fail;
      return { grid: { mode: "month", departDates: [], returnDates: [], cells: {}, sources: [] }, errors: [], fetchedAt: 1 };
    },
  } as unknown as FlightPricesService;
  return { svc, asked };
}
async function gridApp(f?: FlightPricesService) {
  const a = Fastify();
  travelPageRoutes(a, () => [], () => f);
  await a.ready();
  return a;
}

test("grid route: the surface's own navigation asks it (months, or days with a spread) and gets the grid, not a chat turn", async () => {
  const { svc, asked } = fakeFlights();
  const a = await gridApp(svc);
  const month = await a.inject({ url: "/api/travel/flights/grid?from=tlv&to=ROM&month=2027-04&returnMonth=2027-04&currency2=ils" });
  assert.equal(month.statusCode, 200);
  assert.equal((month.json() as { fetchedAt: number }).fetchedAt, 1);
  const around = await a.inject({ url: "/api/travel/flights/grid?from=TLV&to=ROM&depart=2027-03-10&back=2027-03-17&spread=5" });
  assert.equal(around.statusCode, 200);
  assert.deepEqual(asked, [{ from: "TLV", to: "ROM", month: "2027-04", returnMonth: "2027-04", currency2: "ILS" }, { from: "TLV", to: "ROM", depart: "2027-03-10", back: "2027-03-17", spread: 5 }]);
});

test("grid route: bad input is a 400, a missing key a 409 with code no-key, a service that is not there a 404, a failed source a 502", async () => {
  const a = await gridApp(fakeFlights().svc);
  const code = async (q: string) => (await a.inject({ url: `/api/travel/flights/grid?${q}` })).statusCode;
  assert.equal(await code("from=TLV&to=TLV&month=2027-04&returnMonth=2027-04"), 400);
  assert.equal(await code("from=TLV&to=ROMA&month=2027-04&returnMonth=2027-04"), 400);
  assert.equal(await code("from=TLV&to=ROM&month=2027-13&returnMonth=2027-13"), 400);
  assert.equal(await code("from=TLV&to=ROM&month=2027-05&returnMonth=2027-04"), 400);
  assert.equal(await code("from=TLV&to=ROM&depart=2027-03-10&back=2027-03-09"), 400);
  assert.equal(await code("from=TLV&to=ROM&depart=2027-03-10&back=2027-03-17&spread=8"), 400);
  assert.equal(await code("from=TLV&to=ROM&month=2027-04&returnMonth=2027-04&currency2=1"), 400);
  assert.equal(await code("from=TLV&to=ROM"), 400);
  const keyless = await (await gridApp(fakeFlights({ key: false }).svc)).inject({ url: "/api/travel/flights/grid?from=TLV&to=ROM&month=2027-04&returnMonth=2027-04" });
  assert.equal(keyless.statusCode, 409);
  assert.equal((keyless.json() as { code: string }).code, "no-key");
  assert.equal((await (await gridApp()).inject({ url: "/api/travel/flights/grid?from=TLV&to=ROM&month=2027-04&returnMonth=2027-04" })).statusCode, 404);
  const failed = await (await gridApp(fakeFlights({ fail: new TravelError("http", "Travelpayouts: HTTP 500.") }).svc)).inject({ url: "/api/travel/flights/grid?from=TLV&to=ROM&month=2027-04&returnMonth=2027-04" });
  assert.equal(failed.statusCode, 502);
  assert.deepEqual(failed.json(), { error: "Travelpayouts: HTTP 500." });
});

test("travel page: best option searches each trip with the flights tool, adds the weather and ranks them", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const rows = (to: string) => (to === "ATH" ? [{ id: "a", source: "google", airline: "Aegean", out: { stops: 0, minutes: 120 }, back: { stops: 0, minutes: 130 }, price: 200, currency: "USD", ils: 740 }] : to === "ROM" ? [{ id: "r", source: "google", airline: "Wizz", out: { stops: 1, minutes: 300 }, price: 180, currency: "USD", ils: 666 }] : []);
  const flights = fake("travel_search_flights", (i) => ({ output: `Flights to ${String(i.to)}`, surface: { kind: "flight-offers", data: { query: i, rows: rows(String(i.to)) } } }), seen);
  const weather = { place: async (code: string) => (code === "ATH" ? { lat: 1, lon: 2 } : undefined), forTrip: async () => ({ kind: "forecast" as const, score: 90, tempMax: 25, rainyDays: 0, days: 6 }) };
  const a = Fastify();
  travelPageRoutes(a, () => [flights], () => undefined, () => weather as never);
  await a.ready();
  const r = await a.inject({ method: "POST", url: "/api/travel/best", payload: { from: "tlv", adults: 2, options: [{ to: "ath", depart: "2027-05-01", return: "2027-05-06" }, { to: "ROM", depart: "2027-05-01" }, { to: "BCN", depart: "2027-05-02" }] } });
  assert.equal(r.statusCode, 200);
  const body = r.json() as { options: Array<{ to: string; rank: number; weather?: unknown; minutes?: number; reasons: string[] }>; errors: string[]; weatherCredit: string };
  assert.deepEqual(seen.map((s) => [s.from, s.to, s.adults]), [["TLV", "ATH", 2], ["TLV", "ROM", 2], ["TLV", "BCN", 2]]);
  // ROM is cheaper (price weighs 50 %); ATH is faster, direct, with a known weather.
  assert.deepEqual(body.options.map((o) => o.to), ["ROM", "ATH", "BCN"]);
  assert.equal(body.options[1]!.minutes, 250);
  assert.ok(body.options[1]!.weather);
  assert.ok(body.options[1]!.reasons.includes("fastest"));
  assert.ok(body.options[0]!.reasons.includes("cheapest"));
  assert.deepEqual(body.options[2]!.reasons, ["no-price", "weather-unknown"]);
  assert.match(body.errors[0]!, /BCN 2027-05-02: no flights found/);
  assert.match(body.weatherCredit, /Open-Meteo/);
});

test("travel page: best option refuses fewer than 2 or more than 6 trips, bad codes and a return before the departure", async () => {
  const a = await app([fake("travel_search_flights", () => ({ output: "x" }))]);
  const post = (payload: unknown) => a.inject({ method: "POST", url: "/api/travel/best", payload: payload as Record<string, unknown> });
  assert.equal((await post({ options: [{ to: "ATH", depart: "2027-05-01" }] })).statusCode, 400);
  assert.equal((await post({ options: Array.from({ length: 7 }, () => ({ to: "ATH", depart: "2027-05-01" })) })).statusCode, 400);
  assert.equal((await post({ options: [{ to: "ATHX", depart: "2027-05-01" }, { to: "ROM", depart: "2027-05-01" }] })).statusCode, 400);
  assert.equal((await post({ options: [{ to: "ATH", depart: "2027-05-05", return: "2027-05-01" }, { to: "ROM", depart: "2027-05-01" }] })).statusCode, 400);
  // No flights tool: 404.
  const none = await app([]);
  assert.equal((await none.inject({ method: "POST", url: "/api/travel/best", payload: { options: [{ to: "ATH", depart: "2027-05-01" }, { to: "ROM", depart: "2027-05-01" }] } })).statusCode, 404);
});
