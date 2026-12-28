/**
 * The flights chat surface (surfaces.ts; design boards TravelFlightsCalendar and TravelSelfTransferWarning): the logic of
 * its card and panel, with no React and no network so it is tested on its own. The data is what the `flight_prices`
 * tool puts in its result's `surface` field (`kind: "flight-prices"`, packages/core/src/travel/flights.ts): a month of
 * cheapest prices per day and the ranked ways to make the trip. KesherAI only searches; the user books on the site.
 */
import { MULTI_DATA_KIND, parseMulti } from "./multi-city-surface";
import type { ResultExtra } from "./surfaces";
import { AVIASALES, safeFareUrl, type CurrencyMode } from "./travel-price";

export { money, priceText, safeFareUrl, safeFlightUrl, type CurrencyMode } from "./travel-price";

/** The ways an option is made (split-search.ts `OptionKind`). */
export type OptionKind = "direct" | "connection" | "round-trip" | "one-ways" | "self-transfer";

/** The filter chips, in the order they show. */
export const OPTION_KINDS: readonly OptionKind[] = ["direct", "round-trip", "one-ways", "connection", "self-transfer"];

/** The cheapest prices of one day (split-search.ts `CalendarDay`), in USD. */
export interface CalendarDay {
  date: string;
  price: number;
  direct: number | null;
  airline: string;
  transfers: number;
}

/** One ticket of an option (split-search.ts `OptionLeg`). */
export interface OptionLeg {
  from: string;
  to: string;
  date: string;
  departAt: string;
  returnDate?: string;
  price: number;
  airline: string;
  flightNumber: string;
  transfers: number;
  url?: string;
}

/** One way to make the trip (split-search.ts `FlightOption`). */
export interface FlightOption {
  kind: OptionKind;
  total: number;
  direct: boolean;
  legs: OptionLeg[];
  hub?: string;
  gapHours?: number;
  gapDays?: number;
  warnings: string[];
}

/** The second currency: units per USD, the ECB day, and whether the rate is old. */
export interface SecondCurrency {
  currency: string;
  rate: number;
  date: string;
  stale: boolean;
}

/** The user's date limits, "YYYY-MM-DD", inclusive (flights.ts `DateLimits`). */
export interface DateLimits {
  earliest?: string;
  latest?: string;
  latestReturn?: string;
}

/** A day (or a pair of days) with its USD price (flights.ts `PricedDay`). */
export interface PricedDay {
  date: string;
  back?: string;
  price: number;
}

/** @returns Whether a departure on `date` is inside the limits. */
export function mayLeave(date: string, l: DateLimits | undefined): boolean {
  return !l || ((!l.earliest || date >= l.earliest) && (!l.latest || date <= l.latest) && (!l.latestReturn || date <= l.latestReturn));
}

/** @returns The limits as the tool's own input, so a surface's next search keeps them. */
function limitBody(l: DateLimits | undefined): Record<string, string> {
  return { ...(l?.earliest ? { earliest_depart: l.earliest } : {}), ...(l?.latest ? { latest_depart: l.latest } : {}), ...(l?.latestReturn ? { latest_return: l.latestReturn } : {}) };
}

/** @returns The whole days among the limits, or undefined when there is none. */
function parseLimits(raw: unknown): DateLimits | undefined {
  if (!isObj(raw)) return undefined;
  const l: DateLimits = {};
  for (const k of ["earliest", "latest", "latestReturn"] as const) {
    const v = raw[k];
    if (typeof v === "string" && DAY.test(v)) l[k] = v;
  }
  return Object.keys(l).length ? l : undefined;
}

/** @returns The asked day and the closest priced ones, only when whole. */
function parseAsked(raw: Record<string, unknown>): Pick<FlightData, "asked" | "nearest"> {
  const a = raw.asked;
  const day = (v: unknown): v is string => typeof v === "string" && DAY.test(v);
  const asked = isObj(a) && day(a.depart) ? { depart: a.depart, ...(day(a.back) ? { back: a.back } : {}), ...(num(a.price) ? { price: a.price } : {}) } : undefined;
  const nearest = Array.isArray(raw.nearest)
    ? raw.nearest.filter((n): n is PricedDay => isObj(n) && day(n.date) && num(n.price) && (n.back === undefined || day(n.back))).slice(0, 5)
    : [];
  return { ...(asked ? { asked } : {}), ...(nearest.length ? { nearest } : {}) };
}

/** What the surface shows (flights.ts `FlightPricesResult`). */
export interface FlightData {
  from: string;
  to: string;
  month: string;
  returnMonth?: string;
  second?: SecondCurrency | null;
  calendar: { out: CalendarDay[]; back?: CalendarDay[]; roundTrip?: CalendarDay[] };
  options: FlightOption[];
  hubs: string[];
  /** The user's date limits: days outside them are greyed and have no price. */
  limits?: DateLimits;
  /** The day (or pair) he asked about; no `price` when nobody has one. */
  asked?: { depart: string; back?: string; price?: number };
  /** The closest priced days when the asked ones have none. */
  nearest?: PricedDay[];
  /** A return trip: the date grid, shown next to the month calendar. */
  grid?: FlightGridData;
  fetchedAt: number;
  stale: boolean;
  errors: string[];
  source: string;
}

/** One cell of the date grid: the cheapest round trip for a departure day and a return day (USD, one passenger). */
export interface GridCellData {
  price: number;
  /** Where the price came from: travelpayouts, google, skyscanner, kayak, amadeus or duffel. */
  source: string;
  transfers?: number;
  airline?: string;
  url?: string;
}

/** The date grid (core `flight-grid.ts` `FlightGrid`): rows = departure days, columns = return days. */
export interface FlightGridData {
  mode: "around" | "month";
  departDates: string[];
  returnDates: string[];
  /** `"<depart>|<back>"` → cell; a pair nobody priced is absent (shown as "—"). */
  cells: Record<string, GridCellData>;
  sources: string[];
  chosen?: { depart: string; back: string };
}

/** The surface data kind the tool sets. */
export const FLIGHT_DATA_KIND = "flight-prices";

const IATA = /^[A-Z]{3}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** @returns The days that have a date and a price (anything else dropped). */
function days(v: unknown): CalendarDay[] {
  return Array.isArray(v) ? v.filter((d): d is CalendarDay => isObj(d) && typeof d.date === "string" && DAY.test(d.date) && num(d.price)) : [];
}

/**
 * Checks a date grid: day lists, and only cells with a price on a pair that is on the axes.
 *
 * @param raw - The grid as the server sent it.
 * @returns The grid, or undefined when it is not one (or has no days).
 */
export function parseGrid(raw: unknown): FlightGridData | undefined {
  if (!isObj(raw) || (raw.mode !== "around" && raw.mode !== "month")) return undefined;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((d): d is string => typeof d === "string" && DAY.test(d)).slice(0, 31) : []);
  const departDates = list(raw.departDates);
  const returnDates = list(raw.returnDates);
  if (!departDates.length || !returnDates.length || !isObj(raw.cells)) return undefined;
  const cells: Record<string, GridCellData> = {};
  for (const [k, c] of Object.entries(raw.cells)) {
    const [a, b] = k.split("|");
    if (!a || !b || !departDates.includes(a) || !returnDates.includes(b) || !isObj(c) || !num(c.price) || !(c.price > 0) || typeof c.source !== "string") continue;
    cells[k] = { price: c.price, source: c.source, ...(num(c.transfers) ? { transfers: c.transfers } : {}), ...(typeof c.airline === "string" ? { airline: c.airline } : {}), ...(typeof c.url === "string" ? { url: c.url } : {}) };
  }
  const ch = raw.chosen;
  return {
    mode: raw.mode,
    departDates,
    returnDates,
    cells,
    sources: Array.isArray(raw.sources) ? raw.sources.filter((x): x is string => typeof x === "string") : [],
    ...(isObj(ch) && typeof ch.depart === "string" && typeof ch.back === "string" && DAY.test(ch.depart) && DAY.test(ch.back) ? { chosen: { depart: ch.depart, back: ch.back } } : {}),
  };
}

/**
 * Checks the tool's surface data before anything shows it (it comes from the server, but a chat's saved events could be
 * old or hand-edited): the route, the month, and only days and options with the fields the surface reads.
 *
 * @param raw - The `surface.data` of a `flight_prices` result, or the card's saved JSON.
 * @returns The data, or undefined when it is not flight price data.
 */
export function parseFlightData(raw: unknown): FlightData | undefined {
  if (!isObj(raw) || typeof raw.from !== "string" || typeof raw.to !== "string" || !IATA.test(raw.from) || !IATA.test(raw.to)) return undefined;
  if (typeof raw.month !== "string" || !MONTH.test(raw.month) || !isObj(raw.calendar)) return undefined;
  const cal = raw.calendar;
  const options = Array.isArray(raw.options)
    ? raw.options.filter((o): o is FlightOption => isObj(o) && OPTION_KINDS.includes(o.kind as OptionKind) && num(o.total) && Array.isArray(o.legs) && o.legs.length > 0 && o.legs.every((l) => isObj(l) && typeof l.from === "string" && typeof l.to === "string" && typeof l.date === "string" && num(l.price)))
        .map((o) => ({ ...o, warnings: Array.isArray(o.warnings) ? o.warnings.filter((w): w is string => typeof w === "string") : [] }))
    : [];
  const s = raw.second;
  const second = isObj(s) && typeof s.currency === "string" && /^[A-Z]{3}$/.test(s.currency) && num(s.rate) && s.rate > 0 ? { currency: s.currency, rate: s.rate, date: String(s.date ?? ""), stale: s.stale === true } : s === null ? null : undefined;
  return {
    from: raw.from,
    to: raw.to,
    month: raw.month,
    ...(typeof raw.returnMonth === "string" && MONTH.test(raw.returnMonth) ? { returnMonth: raw.returnMonth } : {}),
    ...(second !== undefined ? { second } : {}),
    calendar: { out: days(cal.out), ...(Array.isArray(cal.back) ? { back: days(cal.back) } : {}), ...(Array.isArray(cal.roundTrip) ? { roundTrip: days(cal.roundTrip) } : {}) },
    options,
    ...(parseLimits(raw.limits) ? { limits: parseLimits(raw.limits)! } : {}),
    ...parseAsked(raw),
    hubs: Array.isArray(raw.hubs) ? raw.hubs.filter((h): h is string => typeof h === "string") : [],
    ...(parseGrid(raw.grid) ? { grid: parseGrid(raw.grid)! } : {}),
    fetchedAt: num(raw.fetchedAt) ? raw.fetchedAt : 0,
    stale: raw.stale === true,
    errors: Array.isArray(raw.errors) ? raw.errors.filter((e): e is string => typeof e === "string") : [],
    source: typeof raw.source === "string" ? raw.source : "",
  };
}

/** One destination of an "anywhere" search (packages/core/src/travel/flights.ts `AnywhereCity`). */
export interface AnywhereCity { city: string; airport: string; date: string; price: number; airline: string; transfers: number; url?: string }

/** The data of an "anywhere" search: the cheapest destinations from one origin, in USD. */
export interface AnywhereData {
  anywhere: true;
  from: string;
  month?: string;
  second?: SecondCurrency | null;
  limits?: DateLimits;
  cities: AnywhereCity[];
  fetchedAt: number;
  stale: boolean;
  source: string;
}

/**
 * Checks "anywhere" data before it is shown.
 *
 * @param raw - The `surface.data`, or the card's saved JSON.
 * @returns The data with only whole cities, or undefined when it is not an "anywhere" answer.
 */
export function parseAnywhere(raw: unknown): AnywhereData | undefined {
  if (!isObj(raw) || raw.anywhere !== true || typeof raw.from !== "string" || !IATA.test(raw.from) || !Array.isArray(raw.cities)) return undefined;
  const cities = raw.cities
    .filter((c): c is AnywhereCity => isObj(c) && typeof c.city === "string" && IATA.test(c.city) && typeof c.date === "string" && DAY.test(c.date) && num(c.price) && c.price > 0)
    .slice(0, 100);
  const s = raw.second;
  const second = isObj(s) && typeof s.currency === "string" && IATA.test(s.currency) && num(s.rate) && s.rate > 0 ? { currency: s.currency, rate: s.rate, date: String(s.date ?? ""), stale: s.stale === true } : s === null ? null : undefined;
  return {
    anywhere: true,
    from: raw.from,
    ...(typeof raw.month === "string" && MONTH.test(raw.month) ? { month: raw.month } : {}),
    ...(second !== undefined ? { second } : {}),
    ...(parseLimits(raw.limits) ? { limits: parseLimits(raw.limits)! } : {}),
    cities,
    fetchedAt: num(raw.fetchedAt) ? raw.fetchedAt : 0,
    stale: raw.stale === true,
    source: typeof raw.source === "string" ? raw.source : "",
  };
}

/** Names of common destination city codes (Hebrew, English); another code shows as it is. */
const CITY_NAMES: Record<string, [string, string]> = {
  AMS: ["אמסטרדם", "Amsterdam"], ATH: ["אתונה", "Athens"], BCN: ["ברצלונה", "Barcelona"], BEG: ["בלגרד", "Belgrade"], BER: ["ברלין", "Berlin"], BKK: ["בנגקוק", "Bangkok"],
  BUD: ["בודפשט", "Budapest"], BUH: ["בוקרשט", "Bucharest"], DXB: ["דובאי", "Dubai"], IST: ["איסטנבול", "Istanbul"], LCA: ["לרנקה", "Larnaca"], LON: ["לונדון", "London"],
  MAD: ["מדריד", "Madrid"], MIL: ["מילאנו", "Milan"], NYC: ["ניו יורק", "New York"], PAR: ["פריז", "Paris"], PFO: ["פאפוס", "Paphos"], PRG: ["פראג", "Prague"],
  ROM: ["רומא", "Rome"], SKG: ["סלוניקי", "Thessaloniki"], SOF: ["סופיה", "Sofia"], TBS: ["טביליסי", "Tbilisi"], TIA: ["טירנה", "Tirana"], VIE: ["וינה", "Vienna"], WAW: ["ורשה", "Warsaw"], ETM: ["אילת (רמון)", "Eilat (Ramon)"],
};

/** @returns The city's name in the asked language, or "" when it is not known here. */
export function cityName(code: string, he: boolean): string {
  return CITY_NAMES[code]?.[he ? 0 : 1] ?? "";
}

/**
 * The request for the "anywhere" list (the surface asks the server itself).
 *
 * @param d - The origin, month and second currency to keep.
 * @returns The path and the body (`POST`).
 */
export function anywhereRequest(d: { from: string; month?: string; second?: SecondCurrency | null; limits?: DateLimits }): { path: string; body: Record<string, unknown> } {
  return { path: "/api/travel/search/flight-prices", body: { from: d.from, ...limitBody(d.limits), ...(d.month ? { month: d.month } : {}), ...(d.second ? { currency2: d.second.currency } : {}) } };
}

/** @returns The request that opens one city's month calendar: the month of its cheapest day. */
export function cityMonthRequest(d: Pick<AnywhereData, "from" | "second" | "limits">, c: Pick<AnywhereCity, "city" | "date">): { path: string; body: Record<string, unknown> } {
  return { path: "/api/travel/search/flight-prices", body: { from: d.from, to: c.city, month: c.date.slice(0, 7), ...limitBody(d.limits), ...(d.second ? { currency2: d.second.currency } : {}) } };
}

/**
 * The flights item a tool step made: a successful `flight_prices` step with price data. The item keeps the data as
 * JSON in `data` (the card and the panel read it from there; nothing is fetched again).
 *
 * @param tool - The tool's name; `ok` whether it worked; `extra` the step's surface data.
 * @returns The item, or undefined.
 */
export function flightsFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool === "travel_search_flights" && ok && extra?.surface?.kind === MULTI_DATA_KIND) {
    const m = parseMulti(extra.surface.data);
    if (!m) return undefined;
    const route = [m.legs[0]!.from, ...m.legs.map((l) => l.to)].join(" → ");
    return { kind: "flights", id: `multi-${m.legs.map((l) => `${l.from}${l.to}${l.date}`).join("-")}`, title: route, data: JSON.stringify(m) };
  }
  if (tool !== "flight_prices" || !ok || extra?.surface?.kind !== FLIGHT_DATA_KIND) return undefined;
  const a = parseAnywhere(extra.surface.data);
  if (a) return { kind: "flights", id: `${a.from}-anywhere-${a.month ?? "any"}-${a.fetchedAt}`, title: `${a.from} → ✈ ${a.month ?? ""}`.trim(), data: JSON.stringify(a) };
  const d = parseFlightData(extra.surface.data);
  if (!d) return undefined;
  // By route: a repeated search (another month, a date limit) replaces the card instead of adding one.
  return { kind: "flights", id: `${d.from}-${d.to}`, title: `${d.from} → ${d.to} ${d.month}`, data: JSON.stringify(d) };
}

/**
 * The currency toggle's first position: the second currency alone when it is shekels (the prices the owner reads),
 * both when it is another currency, USD alone when there is no rate.
 *
 * @param second - The second currency and its rate (null or undefined: none).
 * @returns The mode to start in.
 */
export function defaultCurrencyMode(second: SecondCurrency | null | undefined): CurrencyMode {
  return !second ? "usd" : second.currency === "ILS" ? "second" : "both";
}

/** How many colour steps the heat map has (0 = cheapest, green; the last = most expensive, red). */
export const HEAT_STEPS = 5;

/**
 * The heat-map step of a price between the month's lowest and highest (equal steps of the range).
 *
 * @param price - The day's price.
 * @param lo - The lowest price shown.
 * @param hi - The highest price shown.
 * @returns 0 (cheapest) to {@link HEAT_STEPS} - 1 (most expensive); 0 when all prices are the same.
 */
export function heatStep(price: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 0;
  return Math.max(0, Math.min(HEAT_STEPS - 1, Math.floor(((price - lo) / (hi - lo)) * HEAT_STEPS)));
}

/**
 * The price per day the calendar shows for the chips that are on: only direct → each day's direct price (days without
 * one drop out); only round trip → the return-ticket calendar when there is one; otherwise the cheapest of the day.
 *
 * @param d - The data.
 * @param on - The chips that are on (none: all).
 * @returns Date → price.
 */
export function calendarPrices(d: FlightData, on: ReadonlySet<OptionKind>): Map<string, number> {
  const only = on.size === 1 ? [...on][0] : undefined;
  if (only === "direct") return new Map(d.calendar.out.flatMap((x) => (x.direct !== null && num(x.direct) ? [[x.date, x.direct] as const] : [])));
  if (only === "round-trip" && d.calendar.roundTrip?.length) return new Map(d.calendar.roundTrip.map((x) => [x.date, x.price] as const));
  return new Map(d.calendar.out.map((x) => [x.date, x.price] as const));
}

/**
 * The options the chips and the chosen day leave, in their ranked order.
 *
 * @param options - The ranked options.
 * @param on - The chips that are on (none: all kinds).
 * @param day - A day picked in the calendar: only options that leave that day.
 * @returns The options to list.
 */
export function filterOptions(options: readonly FlightOption[], on: ReadonlySet<OptionKind>, day?: string): FlightOption[] {
  return options.filter((o) => (on.size === 0 || on.has(o.kind)) && (!day || o.legs[0]?.date === day));
}

/** @returns How many options each kind has (a chip with none is disabled). */
export function kindCounts(options: readonly FlightOption[]): Record<OptionKind, number> {
  const c = { direct: 0, connection: 0, "round-trip": 0, "one-ways": 0, "self-transfer": 0 } as Record<OptionKind, number>;
  for (const o of options) c[o.kind]++;
  return c;
}

/**
 * The month as a 7-column grid starting on Sunday (Israel's week, and the US one).
 *
 * @param month - "YYYY-MM".
 * @returns `lead`: empty cells before the 1st; `days`: the dates of the month ("YYYY-MM-DD").
 */
export function monthGrid(month: string): { lead: number; days: string[] } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { lead: first.getUTCDay(), days: Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`) };
}

/** @returns "YYYY-MM" one month before or after (`by` -1 or 1). */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** @returns "DDMM" of "YYYY-MM-DD". */
const ddmm = (date: string) => `${date.slice(8, 10)}${date.slice(5, 7)}`;

/**
 * The search page for one day on Aviasales ("TLV0903FCO1": from, day, month, to, [return day and month,] 1 adult).
 *
 * @param from - IATA code; `to` likewise.
 * @param date - Departure "YYYY-MM-DD"; `back` the return day for a return trip.
 * @returns The address, or undefined for a bad code or date.
 */
export function searchUrl(from: string, to: string, date: string, back?: string): string | undefined {
  if (!IATA.test(from) || !IATA.test(to) || !DAY.test(date) || (back !== undefined && !DAY.test(back))) return undefined;
  return `${AVIASALES}search/${from}${ddmm(date)}${to}${back ? ddmm(back) : ""}1`;
}

/** @returns The page a ticket opens: its own fare page on Aviasales, else the search for its day. */
export function legUrl(l: OptionLeg): string | undefined {
  return safeFareUrl(l.url) ?? searchUrl(l.from, l.to, l.date, l.returnDate);
}

/** @returns The cities an option goes through ("TLV → BUD → FCO"; two tickets of one-ways or a return: "TLV → FCO · FCO → TLV"). */
export function optionPath(o: FlightOption): string {
  if (o.kind === "self-transfer" && o.legs.length >= 2) return [o.legs[0]!.from, ...o.legs.map((l) => l.to)].join(" → ");
  return o.legs.map((l) => `${l.from} → ${l.to}`).join(" · ");
}

/** @returns The cheapest day of the calendar (first of equals), or undefined when it has none. */
export function cheapestDay(list: readonly CalendarDay[]): CalendarDay | undefined {
  return list.reduce<CalendarDay | undefined>((a, b) => (!a || b.price < a.price ? b : a), undefined);
}

/** @returns The cheapest day with a direct flight and its price, or undefined. */
export function cheapestDirect(list: readonly CalendarDay[]): { date: string; price: number } | undefined {
  let best: { date: string; price: number } | undefined;
  for (const d of list) if (d.direct !== null && num(d.direct) && (!best || d.direct < best.price)) best = { date: d.date, price: d.direct };
  return best;
}

// --- The date grid: heat, layout and the surface's own navigation (no chat, no model turn). ---

/** @returns The key of a date pair in {@link FlightGridData.cells}. */
export const gridKey = (depart: string, back: string): string => `${depart}|${back}`;

/**
 * The prices on the grid for `adults` passengers (the server's prices are for one), lowest and highest, and the
 * cheapest pair (first of equals, by row then column).
 *
 * @param g - The grid.
 * @param adults - Passengers, 1-9.
 * @returns `lo` and `hi` (0 when the grid has no price) and `cheapest`.
 */
export function gridRange(g: FlightGridData, adults = 1): { lo: number; hi: number; cheapest?: { depart: string; back: string; price: number } } {
  let lo = Infinity;
  let hi = 0;
  let cheapest: { depart: string; back: string; price: number } | undefined;
  for (const d of g.departDates) {
    for (const r of g.returnDates) {
      const c = g.cells[gridKey(d, r)];
      if (!c) continue;
      const p = c.price * adults;
      if (p > hi) hi = p;
      if (p < lo) {
        lo = p;
        cheapest = { depart: d, back: r, price: p };
      }
    }
  }
  return { lo: cheapest ? lo : 0, hi, ...(cheapest ? { cheapest } : {}) };
}

/**
 * Flexible ± days: the date pairs on the grid that are cheaper than the pair the user chose, cheapest first, each with
 * how much it saves (per the grid's price for one passenger, times `adults`).
 *
 * @param g - The grid (around mode, with `chosen`).
 * @param adults - Passengers, 1-9.
 * @param max - How many to return (default 3).
 * @returns The cheaper pairs; empty when the chosen pair has no price or nothing is cheaper.
 */
export function cheaperNearby(g: FlightGridData, adults = 1, max = 3): Array<{ depart: string; back: string; price: number; saving: number }> {
  const base = g.chosen ? g.cells[gridKey(g.chosen.depart, g.chosen.back)] : undefined;
  if (!base) return [];
  const out: Array<{ depart: string; back: string; price: number; saving: number }> = [];
  for (const [k, c] of Object.entries(g.cells)) {
    const [depart, back] = k.split("|") as [string, string];
    if (c.price < base.price && back > depart) out.push({ depart, back, price: c.price * adults, saving: Math.round((base.price - c.price) * adults) });
  }
  return out.sort((a, b) => a.price - b.price || a.depart.localeCompare(b.depart)).slice(0, max);
}

/** Narrowest a cell may get, and the width of the sticky date column, in px (the phone scrolls sideways past these). */
export const GRID_MIN_CELL = 62;
export const GRID_HEAD = 76;
export const GRID_MAX_CELL = 96;

/**
 * How wide the cells are and whether the grid scrolls sideways: with room the cells grow (up to {@link GRID_MAX_CELL}) to
 * fill the width; when {@link GRID_MIN_CELL} each does not fit (a 390 px phone with 7 or more columns) they keep that
 * width, the sticky headers stay in view and the grid scrolls.
 *
 * @param cols - Return-day columns.
 * @param width - The width the grid has, px.
 */
export function gridLayout(cols: number, width: number): { cell: number; scroll: boolean } {
  const room = Math.floor((width - GRID_HEAD) / Math.max(1, cols));
  return room >= GRID_MIN_CELL ? { cell: Math.min(GRID_MAX_CELL, room), scroll: false } : { cell: GRID_MIN_CELL, scroll: true };
}

/** What the grid keeps to ask again by itself: the route, the days or months, the spread and the passengers. */
export interface GridView {
  from: string;
  to: string;
  mode: "around" | "month";
  /** Month mode: the departure and return months. */
  month?: string;
  returnMonth?: string;
  /** Around mode: the chosen days and the spread each way. */
  depart?: string;
  back?: string;
  spread: number;
  adults: number;
  /** The second currency to ask for ("ILS"). */
  currency2?: string;
  /** The user's date limits, kept by every move. */
  limits?: DateLimits;
}

/** @returns The view a grid was made for (its axes tell the months, the chosen days and the spread). */
export function viewOf(g: FlightGridData, from: string, to: string, over: Partial<GridView> = {}): GridView {
  const dep = g.departDates;
  const ret = g.returnDates;
  const base: GridView = g.mode === "around" && g.chosen
    ? { from, to, mode: "around", depart: g.chosen.depart, back: g.chosen.back, spread: Math.min(7, Math.max(1, ...dep.map((d) => Math.abs(tripDays(g.chosen!.depart, d))), ...ret.map((d) => Math.abs(tripDays(g.chosen!.back, d))))), adults: 1 }
    : { from, to, mode: "month", month: dep[0]!.slice(0, 7), returnMonth: ret[0]!.slice(0, 7), spread: 3, adults: 1 };
  return { ...base, ...over };
}

/**
 * The server route that gives the grid for a view: the surface asks it itself, never the chat.
 *
 * @param v - The view.
 * @returns The path with its query (`GET`).
 */
export function gridRequest(v: GridView): string {
  const p = new URLSearchParams({ from: v.from, to: v.to });
  if (v.mode === "around" && v.depart && v.back) {
    p.set("depart", v.depart);
    p.set("back", v.back);
    p.set("spread", String(v.spread));
  } else {
    p.set("month", v.month ?? "");
    p.set("returnMonth", v.returnMonth ?? v.month ?? "");
  }
  if (v.currency2) p.set("currency2", v.currency2);
  for (const [k, x] of Object.entries(v.limits ?? {})) if (x) p.set(k, x);
  return `/api/travel/flights/grid?${p.toString()}`;
}

/** @returns `date` moved by `days` (UTC, so a time zone never moves a day). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** @returns The days between two dates (back minus depart). */
export function tripDays(depart: string, back: string): number {
  return Math.round((Date.parse(`${back}T00:00:00Z`) - Date.parse(`${depart}T00:00:00Z`)) / 86_400_000);
}

/**
 * The view after ‹ (by -1) or › (by +1): a month grid moves both months by one; a grid around days moves both days by
 * the week.
 */
export function shiftView(v: GridView, by: -1 | 1): GridView {
  if (v.mode === "around" && v.depart && v.back) return { ...v, depart: addDays(v.depart, 7 * by), back: addDays(v.back, 7 * by) };
  return { ...v, month: shiftMonth(v.month ?? "", by), returnMonth: shiftMonth(v.returnMonth ?? v.month ?? "", by) };
}

/** @returns The view with another trip length (days between the two chosen days, 1-60); a month grid is unchanged. */
export function withTripLength(v: GridView, days: number): GridView {
  if (v.mode !== "around" || !v.depart) return v;
  return { ...v, back: addDays(v.depart, Math.min(60, Math.max(1, Math.round(days)))) };
}

/** @returns The view with another spread (1-7 days each way) or passengers (1-9). */
export function withSpread(v: GridView, spread: number): GridView {
  return { ...v, spread: Math.min(7, Math.max(1, Math.round(spread) || 3)) };
}
/** @returns The view with another number of passengers (1-9). */
export function withAdults(v: GridView, adults: number): GridView {
  return { ...v, adults: Math.min(9, Math.max(1, Math.round(adults) || 1)) };
}

/**
 * The request the month calendar's ‹ › sends: the month's prices straight from the server (the same tool the chat uses,
 * called by the surface), not a message to the chat.
 *
 * @param d - The data now shown.
 * @param by - -1 or +1 month.
 * @returns The path and the body (`POST`), with the second currency kept.
 */
export function monthRequest(d: Pick<FlightData, "from" | "to" | "month" | "returnMonth" | "second" | "limits">, by: number): { path: string; body: Record<string, unknown> } {
  return {
    path: "/api/travel/search/flight-prices",
    body: {
      from: d.from,
      to: d.to,
      month: shiftMonth(d.month, by),
      ...limitBody(d.limits),
      ...(d.returnMonth ? { return_month: shiftMonth(d.returnMonth, by) } : {}),
      ...(d.second ? { currency2: d.second.currency } : {}),
    },
  };
}
