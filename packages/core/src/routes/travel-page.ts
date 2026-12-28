import type { FastifyInstance } from "fastify";
import type { AgentTool } from "@kesher/agent";
import type { FlightPricesService } from "../travel/flights.js";
import { FLIGHT_PRICES_NO_KEY, FLIGHTS_NO_SOURCE } from "../travel/tools.js";
import { TravelError } from "../travel/types.js";
import { NO_KEY_TEXT } from "../travel/service.js";
import type { BestResult } from "../travel/best-option.js";
import { cleanBestBody, runBest } from "../travel/best-run.js";
import type { TripWeather } from "../travel/weather.js";
import type { Geocoder } from "../travel/geocode.js";

/**
 * The searches of the Travel page (`#/travel`, computer and phone), one route for each tab. Each runs the SAME chat tool
 * (`travelTools`), so the page and the chat share one set of rules: the same cleaning of the input, the same providers,
 * the same private-browser reading and the same "search only, never book". Nothing here searches by itself.
 */

/** The tab (the path's last piece) → the chat tool that does the work. Anything else is a 404, never a tool by name. */
export const TRAVEL_PAGE_TOOLS: Readonly<Record<string, string>> = {
  /** Month price calendar and the cheapest ways (needs the Travelpayouts key). */
  "flight-prices": "flight_prices",
  /** Flights on set dates (needs the Amadeus or Duffel key). */
  flights: "travel_search_flights",
  stays: "stay_search",
  tours: "tour_search",
  /** A YouTube or article link → places, dates and prices. */
  link: "trip_from_link",
  /** A price watch for a flight or a stay. */
  watch: "travel_watch",
};

/** What a search answers: the text the chat's model would read, and the data the page's panels draw. */
export interface TravelPageResult {
  output: string;
  /** For `flight-prices`, `stays` and `tours`: what FlightsPanel, StaysPanel and ToursPanel show. */
  surface?: { kind: string; data: unknown };
}

/**
 * Registers `POST /api/travel/search/:tab`. The body is the tool's own input (`{ to, month }` for `flight-prices`,
 * `{ city, checkin, checkout }` for `stays`…). 400: the tool refused the input (its line is the answer's `error`);
 * 409 with `code: "no-key"`: a key is missing (the page links to Settings › Travel); 404: not a tab, or the tool is not
 * offered here; 200: a {@link TravelPageResult}. A closed connection stops the search.
 *
 * @param app - Fastify instance.
 * Also `GET /api/travel/flights/grid`: the date grid on its own, for the surface's own navigation (the ‹ › arrows, the
 * trip length, the spread): the surface keeps its query and asks here, never the chat and never a model turn.
 *
 * @param app - Fastify instance.
 * @param tools - The chat's travel tools, read at each call (they follow the settings and the loaded model).
 * @param flights - The month prices service (Travelpayouts), read at each call; without it the grid route is a 404.
 * Also `POST /api/travel/best`: several trips compared (see {@link bestRoute}).
 *
 * @param weather - The Open-Meteo lookups for the best option (none: options are ranked without weather).
 */
export function travelPageRoutes(app: FastifyInstance, tools: () => AgentTool[], flights: () => FlightPricesService | undefined = () => undefined, weather: () => TripWeather | undefined = () => undefined, geocoder: () => Geocoder | undefined = () => undefined): void {
  bestRoute(app, tools, weather);

  // Stay coordinates for the map: asked only when a map is opened, never as part of a search (travel/geocode.ts).
  app.post<{ Body: { city?: unknown; names?: unknown } | null }>("/api/travel/geocode", async (req, reply) => {
    const g = geocoder();
    if (!g) return reply.code(404).send({ error: "The map places are not available here." });
    const city = typeof req.body?.city === "string" ? req.body.city.trim().slice(0, 60) : "";
    const names = Array.isArray(req.body?.names) ? req.body.names.filter((n): n is string => typeof n === "string").slice(0, 100) : [];
    if (!city || !names.length) return reply.code(400).send({ error: "city and names are needed." });
    const stop = new AbortController();
    reply.raw.once("close", () => stop.abort());
    return g.lookup(names, city, stop.signal);
  });

  app.get<{ Querystring: Record<string, string | undefined> }>("/api/travel/flights/grid", async (req, reply) => {
    const svc = flights();
    if (!svc) return reply.code(404).send({ error: "The price grid is not available here." });
    const q = req.query;
    const code = (v: string | undefined) => (v && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
    const day = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : undefined);
    const month = (v: string | undefined) => (v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined);
    const from = code(q.from);
    const to = code(q.to);
    if (!from || !to || from === to) return reply.code(400).send({ error: "from and to must be two different 3-letter airport codes." });
    const currency2 = q.currency2 === undefined ? undefined : /^[A-Za-z]{3}$/.test(q.currency2) ? q.currency2.toUpperCase() : null;
    if (currency2 === null) return reply.code(400).send({ error: "currency2 must be a 3-letter currency code." });
    let g: Parameters<FlightPricesService["grid"]>[0];
    if (q.depart !== undefined || q.back !== undefined) {
      const depart = day(q.depart);
      const back = day(q.back);
      const spread = q.spread === undefined ? 3 : Number(q.spread);
      if (!depart || !back || back <= depart) return reply.code(400).send({ error: "depart and back must be dates, back after depart." });
      if (!Number.isInteger(spread) || spread < 1 || spread > 7) return reply.code(400).send({ error: "spread must be 1 to 7." });
      g = { from, to, depart, back, spread, ...(currency2 ? { currency2 } : {}) };
    } else {
      const m = month(q.month);
      const r = month(q.returnMonth);
      if (!m || !r || r < m) return reply.code(400).send({ error: "month and returnMonth must be YYYY-MM, the return not before the departure." });
      g = { from, to, month: m, returnMonth: r, ...(currency2 ? { currency2 } : {}) };
    }
    const limits = { earliest: day(q.earliest), latest: day(q.latest), latestReturn: day(q.latestReturn) };
    if (limits.earliest || limits.latest || limits.latestReturn) g = { ...g, limits };
    if (!svc.hasKey()) return reply.code(409).send({ error: FLIGHT_PRICES_NO_KEY, code: "no-key" });
    const stop = new AbortController();
    reply.raw.once("close", () => stop.abort());
    try {
      return await svc.grid(g, stop.signal);
    } catch (e) {
      if (e instanceof TravelError) return reply.code(e.code === "no-key" ? 409 : 502).send({ error: e.message, ...(e.code === "no-key" ? { code: "no-key" } : {}) });
      return reply.code(502).send({ error: "The price grid failed." });
    }
  });

  app.post<{ Params: { tab: string }; Body: Record<string, unknown> | null }>("/api/travel/search/:tab", async (req, reply) => {
    const name = Object.hasOwn(TRAVEL_PAGE_TOOLS, req.params.tab) ? TRAVEL_PAGE_TOOLS[req.params.tab] : undefined;
    const tool = name ? tools().find((t) => t.spec.name === name) : undefined;
    if (!tool) return reply.code(404).send({ error: "This search is not available here." });
    const input = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    // The search stops when the page goes away (a closed tab, a phone that lost the connection).
    const stop = new AbortController();
    reply.raw.once("close", () => stop.abort());
    const out = await tool.run(input, { signal: stop.signal, recordChange: () => undefined });
    if (out.output === NO_KEY_TEXT || out.output === FLIGHT_PRICES_NO_KEY || out.output.startsWith(FLIGHTS_NO_SOURCE)) return reply.code(409).send({ error: out.output, code: "no-key" });
    if (out.output.startsWith("Error:")) return reply.code(400).send({ error: out.output.slice(6).trim() });
    const result: TravelPageResult = { output: out.output, ...(out.surface ? { surface: out.surface } : {}) };
    return result;
  });
}

/** The body check of `POST /api/travel/best` (it lives with the shared runner, travel/best-run.ts). */
export { cleanBestBody };

/**
 * Registers `POST /api/travel/best`: each ticked trip is searched with the chat's own `travel_search_flights` (one after
 * the other, so the private browser is never shared), its weather asked from Open-Meteo at the same time, and the
 * trips ranked (`best-option.ts`). 400: a bad body; 404: no flights tool here; 200: a {@link BestResult}.
 *
 * @param app - Fastify instance.
 * @param tools - The chat's travel tools.
 * @param weather - The weather lookups (none: ranked without weather).
 */
function bestRoute(app: FastifyInstance, tools: () => AgentTool[], weather: () => TripWeather | undefined): void {
  app.post<{ Body: unknown }>("/api/travel/best", async (req, reply) => {
    const body = cleanBestBody(req.body);
    if ("error" in body) return reply.code(400).send({ error: body.error });
    const tool = tools().find((t) => t.spec.name === "travel_search_flights");
    if (!tool) return reply.code(404).send({ error: "This search is not available here." });
    const stop = new AbortController();
    reply.raw.once("close", () => stop.abort());
    const result: BestResult = await runBest(body, tool, weather(), stop.signal);
    return result;
  });
}
