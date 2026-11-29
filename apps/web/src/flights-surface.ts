/**
 * The flights chat surface (surfaces.ts; design boards TravelFlightsCalendar and TravelSelfTransferWarning): the logic of
 * its card and panel, with no React and no network so it is tested on its own. The data is what the `flight_prices`
 * tool puts in its result's `surface` field (`kind: "flight-prices"`, packages/core/src/travel/flights.ts): a month of
 * cheapest prices per day and the ranked ways to make the trip. KesherAI only searches; the user books on the site.
 */
import type { ChatSurface, ResultExtra } from "./surfaces";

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
  fetchedAt: number;
  stale: boolean;
  errors: string[];
  source: string;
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
    hubs: Array.isArray(raw.hubs) ? raw.hubs.filter((h): h is string => typeof h === "string") : [],
    fetchedAt: num(raw.fetchedAt) ? raw.fetchedAt : 0,
    stale: raw.stale === true,
    errors: Array.isArray(raw.errors) ? raw.errors.filter((e): e is string => typeof e === "string") : [],
    source: typeof raw.source === "string" ? raw.source : "",
  };
}

/**
 * The flights item a tool step made: a successful `flight_prices` step with price data. The item keeps the data as
 * JSON in `data` (the card and the panel read it from there; nothing is fetched again).
 *
 * @param tool - The tool's name; `ok` whether it worked; `extra` the step's surface data.
 * @returns The item, or undefined.
 */
export function flightsFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "flight_prices" || !ok || extra?.surface?.kind !== FLIGHT_DATA_KIND) return undefined;
  const d = parseFlightData(extra.surface.data);
  if (!d) return undefined;
  return { kind: "flights", id: `${d.from}-${d.to}-${d.month}${d.returnMonth ? `-${d.returnMonth}` : ""}-${d.fetchedAt}`, title: `${d.from} → ${d.to} ${d.month}`, data: JSON.stringify(d) };
}

/** How prices show: USD only, USD with the second currency small beside it, or only the second currency. */
export type CurrencyMode = "usd" | "both" | "second";

/**
 * One amount in a currency, per locale, without cents (compact "$12K" from 10,000 when `compact`).
 *
 * @param n - The amount.
 * @param currency - Its ISO code.
 * @param locale - "he" or "en".
 * @param compact - Shorten big amounts (the phone's calendar cells).
 * @returns The formatted amount.
 */
export function money(n: number, currency: string, locale: string, compact = false): string {
  const short = compact && Math.abs(n) >= 10_000;
  return new Intl.NumberFormat(locale === "he" ? "he-IL" : "en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: short ? 1 : 0, ...(short ? { notation: "compact" } : {}) }).format(n);
}

/**
 * A USD price as the currency toggle shows it: the main amount, and the second currency (small, beside it) in "both".
 * With no second currency (not asked, or no rate) it is always USD alone.
 *
 * @param usd - The price in USD.
 * @param mode - The toggle.
 * @param second - The second currency and its rate.
 * @param locale - "he" or "en".
 * @param compact - Shorten big amounts.
 * @returns `main`, and `sub` when the second currency shows beside it.
 */
export function priceText(usd: number, mode: CurrencyMode, second: SecondCurrency | null | undefined, locale: string, compact = false): { main: string; sub?: string } {
  if (!second || mode === "usd") return { main: money(usd, "USD", locale, compact) };
  const other = money(usd * second.rate, second.currency, locale, compact);
  return mode === "second" ? { main: other } : { main: money(usd, "USD", locale, compact), sub: other };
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

/** The only site whose pages the surface opens. */
const AVIASALES = "https://www.aviasales.com/";

/** @returns The address when it is an https page on Aviasales, else undefined (an address from elsewhere never opens). */
export function safeFareUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.origin === "https://www.aviasales.com" ? u.href : undefined;
  } catch {
    return undefined;
  }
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

/** The flights surface: a small card in the message and the calendar panel; the phone sees it all and asks the chat. */
export const flightsSurface: ChatSurface = {
  id: "flights",
  title: { he: "טיסות", en: "Flights" },
  kinds: ["flights"],
  fromResult: (tool, ok, _output, extra) => flightsFromResult(tool, ok, extra),
  card: () => import("./FlightsSurface").then((m) => ({ default: m.FlightsCard })),
  panel: () => import("./FlightsSurface").then((m) => ({ default: m.FlightsPanel })),
  panelClass: "flights-panel",
  tools: ["flight_prices"],
  phone: "view+ask",
  versions: "none",
};
