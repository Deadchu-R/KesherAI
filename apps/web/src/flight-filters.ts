/**
 * Filters, ranking and cards for the flights search on set days (the Travel page, `#/travel`): pure, no React and no
 * network, so every rule is tested alone. The rows come from `POST /api/travel/search/flights` (core `flight-sites.ts`
 * `FlightRowsResult`: airline APIs, Travelpayouts and the sites read in the private browser, each row with its source).
 * Filtering works on what a row says (times, stops, duration, airline); a row that does not say a thing (no duration)
 * is never hidden by a filter on it. Layover length, long stopovers, bags and weather are not in the rows yet (WORK_LIST).
 * KesherAI never books: a card's buttons open the source's page.
 */
import { priceText, safeFlightUrl, type SecondCurrency } from "./flights-surface";

/** One direction of a row ("HH:MM" local times; unknown parts left out). */
export interface RowLegData {
  depart?: string;
  arrive?: string;
  stops: number;
  minutes?: number;
}

/** One flight option from any source. */
export interface FlightRowData {
  id: string;
  source: string;
  airline: string;
  israeli?: boolean;
  out: RowLegData;
  back?: RowLegData;
  price: number;
  currency: string;
  ils?: number;
  url?: string;
}

/** What the exact-days search answers (the `surface.data` of `travel_search_flights`). */
export interface FlightRowsData {
  query: { from: string; to: string; depart: string; return?: string; adults: number; cabin: string };
  rows: FlightRowData[];
  links: Array<{ site: string; url: string }>;
  used: string[];
  readNote: string;
  errors: string[];
  grid?: unknown;
  fetchedAt: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const TIME = /^\d{2}:\d{2}$/;

/** @returns A leg with only the fields the page reads, or undefined. */
function leg(v: unknown): RowLegData | undefined {
  if (!isObj(v) || !num(v.stops) || v.stops < 0) return undefined;
  return { stops: Math.floor(v.stops), ...(typeof v.depart === "string" && TIME.test(v.depart) ? { depart: v.depart } : {}), ...(typeof v.arrive === "string" && TIME.test(v.arrive) ? { arrive: v.arrive } : {}), ...(num(v.minutes) && v.minutes > 0 ? { minutes: v.minutes } : {}) };
}

/**
 * Checks the search's data before anything shows it: the query, and only rows with a price and a first leg.
 *
 * @param raw - The `surface.data` of the answer.
 * @returns The data, or undefined when it is not a flights search.
 */
export function parseFlightRows(raw: unknown): FlightRowsData | undefined {
  if (!isObj(raw) || !isObj(raw.query) || typeof raw.query.from !== "string" || typeof raw.query.to !== "string" || typeof raw.query.depart !== "string" || !Array.isArray(raw.rows)) return undefined;
  const q = raw.query;
  const rows: FlightRowData[] = [];
  for (const r of raw.rows) {
    if (!isObj(r) || typeof r.id !== "string" || typeof r.source !== "string" || !num(r.price) || !(r.price > 0) || typeof r.currency !== "string") continue;
    const out = leg(r.out);
    if (!out) continue;
    const back = leg(r.back);
    rows.push({ id: r.id, source: r.source, airline: typeof r.airline === "string" ? r.airline : "", ...(r.israeli === true ? { israeli: true } : {}), out, ...(back ? { back } : {}), price: r.price, currency: r.currency, ...(num(r.ils) ? { ils: r.ils } : {}), ...(typeof r.url === "string" ? { url: r.url } : {}) });
  }
  return {
    query: { from: q.from as string, to: q.to as string, depart: q.depart as string, ...(typeof q.return === "string" ? { return: q.return } : {}), adults: num(q.adults) ? q.adults : 1, cabin: typeof q.cabin === "string" ? q.cabin : "economy" },
    rows,
    links: Array.isArray(raw.links) ? raw.links.filter((l): l is { site: string; url: string } => isObj(l) && typeof l.site === "string" && !!safeFlightUrl(typeof l.url === "string" ? l.url : undefined)) : [],
    used: Array.isArray(raw.used) ? raw.used.filter((u): u is string => typeof u === "string") : [],
    readNote: typeof raw.readNote === "string" ? raw.readNote : "",
    errors: Array.isArray(raw.errors) ? raw.errors.filter((e): e is string => typeof e === "string") : [],
    ...(raw.grid !== undefined ? { grid: raw.grid } : {}),
    fetchedAt: num(raw.fetchedAt) ? raw.fetchedAt : 0,
  };
}

/**
 * The shekel rate the rows imply (shekels per dollar, from a USD row that has both), so the page can show the second currency.
 *
 * @param rows - The rows.
 * @returns The second currency, or undefined when no USD row has a shekel price.
 */
export function secondFrom(rows: readonly FlightRowData[]): SecondCurrency | undefined {
  const r = rows.find((x) => x.currency === "USD" && x.ils !== undefined && x.price > 0);
  return r ? { currency: "ILS", rate: r.ils! / r.price, date: "", stale: false } : undefined;
}

/** The parts of a day a departure or an arrival can be limited to. */
export type DayPart = "night" | "morning" | "afternoon" | "evening";
export const DAY_PARTS: readonly DayPart[] = ["morning", "afternoon", "evening", "night"];

/** @returns The part of the day of "HH:MM": night 00-05, morning 05-12, afternoon 12-18, evening 18-24. */
export function dayPartOf(time: string): DayPart {
  const h = Number(time.slice(0, 2));
  return h < 5 ? "night" : h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
}

/** What the user switched on. An empty or unset field limits nothing. */
export interface FlightFilters {
  /** No connections at all. */
  direct: boolean;
  /** At most this many connections each way. */
  maxStops?: 0 | 1 | 2;
  /** Longest total flying time, hours (out and back together). */
  maxHours?: number;
  /** The outbound leaves / arrives in one of these parts of the day. */
  departParts: DayPart[];
  arriveParts: DayPart[];
  /** Airlines to keep (any of), and airlines to leave out; matched on the name or its code, case-insensitive. */
  include: string[];
  exclude: string[];
  /** Only these sources (airline APIs, Travelpayouts, sites). */
  sources: string[];
}

/** @returns No filter on. */
export const noFilters = (): FlightFilters => ({ direct: false, departParts: [], arriveParts: [], include: [], exclude: [], sources: [] });

/** @returns The most connections of a row, either way. */
export const stopsOf = (r: FlightRowData): number => Math.max(r.out.stops, r.back?.stops ?? 0);

/** @returns The total flying time in minutes, or undefined when a leg does not say. */
export function totalMinutes(r: FlightRowData): number | undefined {
  if (r.out.minutes === undefined || (r.back && r.back.minutes === undefined)) return undefined;
  return r.out.minutes + (r.back?.minutes ?? 0);
}

const sameAirline = (name: string, wanted: string): boolean => {
  const n = name.toLowerCase();
  const w = wanted.trim().toLowerCase();
  return !!w && (n === w || n.includes(w) || n.split(/\s+/).includes(w));
};

/**
 * The rows a set of filters lets through. A filter on something a row does not say (no duration, no time) keeps the row.
 *
 * @param rows - The rows.
 * @param f - The filters.
 */
export function applyFilters(rows: readonly FlightRowData[], f: FlightFilters): FlightRowData[] {
  const limit = f.direct ? 0 : f.maxStops;
  return rows.filter((r) => {
    if (limit !== undefined && stopsOf(r) > limit) return false;
    const t = totalMinutes(r);
    if (f.maxHours !== undefined && t !== undefined && t > f.maxHours * 60) return false;
    if (f.departParts.length && r.out.depart && !f.departParts.includes(dayPartOf(r.out.depart))) return false;
    if (f.arriveParts.length && r.out.arrive && !f.arriveParts.includes(dayPartOf(r.out.arrive))) return false;
    if (f.include.length && !f.include.some((a) => sameAirline(r.airline, a))) return false;
    if (f.exclude.some((a) => sameAirline(r.airline, a))) return false;
    if (f.sources.length && !f.sources.includes(r.source)) return false;
    return true;
  });
}

/** @returns How many filters are on (for the "Clear" button and the badge). */
export function filtersOn(f: FlightFilters): number {
  return [f.direct, f.maxStops !== undefined && !f.direct, f.maxHours !== undefined, f.departParts.length > 0, f.arriveParts.length > 0, f.include.length > 0, f.exclude.length > 0, f.sources.length > 0].filter(Boolean).length;
}

/** @returns The airlines in the rows, by how many rows each has (names as the sources give them). */
export function airlinesOf(rows: readonly FlightRowData[]): Array<{ name: string; count: number }> {
  const m = new Map<string, number>();
  for (const r of rows) if (r.airline) m.set(r.airline, (m.get(r.airline) ?? 0) + 1);
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** @returns The longest total flying time in the rows, in whole hours (the slider's top), or 0 when none says. */
export function longestHours(rows: readonly FlightRowData[]): number {
  return Math.ceil(Math.max(0, ...rows.map((r) => (totalMinutes(r) ?? 0) / 60)));
}

/** How the cards are ordered. */
export type SortBy = "best" | "cheapest" | "fastest" | "fewest";

/** A row's price on one scale for ranking: shekels when known, else dollars (the rows of one search share a scale). */
const worth = (r: FlightRowData): number => r.ils ?? r.price;

/**
 * Orders rows. "best" mixes price (60 %), flying time (25 %) and connections (15 %), each scaled 0-1 over the rows, so a
 * slightly dearer direct flight can beat a cheap one with two stops; a row with no duration counts as the average.
 *
 * @param rows - The rows (not changed).
 * @param by - The order.
 */
export function sortRows(rows: readonly FlightRowData[], by: SortBy): FlightRowData[] {
  const list = [...rows];
  if (by === "cheapest") return list.sort((a, b) => worth(a) - worth(b));
  if (by === "fastest") return list.sort((a, b) => (totalMinutes(a) ?? Infinity) - (totalMinutes(b) ?? Infinity) || worth(a) - worth(b));
  if (by === "fewest") return list.sort((a, b) => stopsOf(a) - stopsOf(b) || worth(a) - worth(b));
  const prices = list.map(worth);
  const mins = list.map(totalMinutes).filter((m): m is number => m !== undefined);
  const scale = (v: number, lo: number, hi: number) => (hi > lo ? (v - lo) / (hi - lo) : 0);
  const pLo = Math.min(...prices);
  const pHi = Math.max(...prices);
  const mLo = Math.min(...mins, Infinity);
  const mHi = Math.max(...mins, -Infinity);
  const mAvg = mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : 0;
  const sHi = Math.max(0, ...list.map(stopsOf));
  const score = (r: FlightRowData) => 0.6 * scale(worth(r), pLo, pHi) + 0.25 * (mins.length ? scale(totalMinutes(r) ?? mAvg, mLo, mHi) : 0) + 0.15 * (sHi ? stopsOf(r) / sHi : 0);
  return list.sort((a, b) => score(a) - score(b) || worth(a) - worth(b));
}

/** The sources whose prices are per passenger (the sites' pages, Travelpayouts); the airline APIs give the whole group's price. */
const PER_PERSON = new Set(["travelpayouts", "google", "skyscanner", "kayak"]);

/** The names of the sources for people. */
export const SOURCE_NAMES: Record<string, string> = { travelpayouts: "Travelpayouts", google: "Google Flights", skyscanner: "Skyscanner", kayak: "Kayak", amadeus: "Amadeus", duffel: "Duffel" };

/** One price with its shekel value when known. */
export interface Amount {
  amount: number;
  currency: string;
  ils?: number;
}

/**
 * The price per person and for the whole group of a row.
 *
 * @param r - The row.
 * @param adults - Passengers (1-9).
 */
export function pricesOf(r: FlightRowData, adults: number): { person: Amount; group: Amount } {
  const n = Math.max(1, adults);
  const one = (k: number, ils: number | undefined): Amount => ({ amount: Math.round(r.price * k), currency: r.currency, ...(ils !== undefined ? { ils: Math.round(ils * k) } : {}) });
  return PER_PERSON.has(r.source) ? { person: one(1, r.ils), group: one(n, r.ils) } : { person: one(1 / n, r.ils), group: one(1, r.ils) };
}

/** @returns "3h55" from minutes, "" when unknown. */
export function durationText(min: number | undefined): string {
  return min === undefined ? "" : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
}

/** What a card shows. */
export interface FlightCard {
  id: string;
  airline: string;
  israeli: boolean;
  source: string;
  /** "06:10 → 09:05" (or the departure only, or "" when no time is known). */
  times: string;
  backTimes: string;
  stops: number;
  duration: string;
  person: Amount;
  group: Amount;
  /** True when the group price is the person price times the passengers (a per-passenger source). */
  perPersonSource: boolean;
}

/** @returns The data of one card. */
export function cardOf(r: FlightRowData, adults: number): FlightCard {
  const p = pricesOf(r, adults);
  const t = (l: RowLegData | undefined) => (l?.depart ? (l.arrive ? `${l.depart} → ${l.arrive}` : l.depart) : "");
  return { id: r.id, airline: r.airline, israeli: !!r.israeli, source: r.source, times: t(r.out), backTimes: t(r.back), stops: stopsOf(r), duration: durationText(totalMinutes(r)), person: p.person, group: p.group, perPersonSource: PER_PERSON.has(r.source) };
}

/** One leg in the details sheet. */
export interface DetailLeg {
  label: "out" | "back";
  depart?: string;
  arrive?: string;
  stops: number;
  duration: string;
}

/** What the details sheet shows. */
export interface FlightDetails {
  card: FlightCard;
  legs: DetailLeg[];
  /** Notes in words the page translates: keys, not sentences. */
  notes: Array<"layover-unknown" | "bags-unknown" | "per-person" | "group-total" | "never-books">;
  /** Pages to open: the row's own (checked), then the sites' search pages. */
  links: Array<{ label: string; url: string }>;
}

/**
 * The details of one option: its legs, what the source does not say, and where to open it (https, on Aviasales or one of
 * the three sites only).
 *
 * @param r - The row.
 * @param data - The search it came from (the adults, the sites' search pages).
 */
export function detailsOf(r: FlightRowData, data: Pick<FlightRowsData, "query" | "links">): FlightDetails {
  const card = cardOf(r, data.query.adults);
  const legs: DetailLeg[] = [{ label: "out", ...(r.out.depart ? { depart: r.out.depart } : {}), ...(r.out.arrive ? { arrive: r.out.arrive } : {}), stops: r.out.stops, duration: durationText(r.out.minutes) }];
  if (r.back) legs.push({ label: "back", ...(r.back.depart ? { depart: r.back.depart } : {}), ...(r.back.arrive ? { arrive: r.back.arrive } : {}), stops: r.back.stops, duration: durationText(r.back.minutes) });
  const notes: FlightDetails["notes"] = [];
  if (card.stops > 0) notes.push("layover-unknown");
  notes.push("bags-unknown", card.perPersonSource ? "per-person" : "group-total", "never-books");
  const links: FlightDetails["links"] = [];
  const own = safeFlightUrl(r.url);
  if (own) links.push({ label: SOURCE_NAMES[r.source] ?? r.source, url: own });
  for (const l of data.links) {
    const u = safeFlightUrl(l.url);
    if (u && !links.some((x) => x.url === u)) links.push({ label: SOURCE_NAMES[l.site] ?? l.site, url: u });
  }
  return { card, legs, notes, links };
}

/** @returns The price text of an amount in the user's currency ("₪1,184", or "$327"), with its second currency when it has one. */
export function amountText(a: Amount, second: SecondCurrency | null | undefined, locale: string): { main: string; sub?: string } {
  if (a.currency === "USD") return priceText(a.amount, second ? "both" : "usd", second, locale, true);
  const main = new Intl.NumberFormat(locale, { style: "currency", currency: a.currency, maximumFractionDigits: 0 }).format(a.amount);
  return a.ils !== undefined ? { main: `₪${a.ils.toLocaleString("en-US")}`, sub: main } : { main };
}
