import { readFile } from "node:fs/promises";
import { buildGrid, gridAxes, monthsOf, type FlightGrid, type GridEntry } from "./flight-grid.js";
import { dayDiff, monthCalendar, splitSearch, type CalendarDay, type FlightOption } from "./split-search.js";
import { arr, obj, str, TravelError, type HttpFetch } from "./types.js";
import { writeFileSafe } from "../replace-file.js";
import { kesherdSaved } from "../kesherd-stores.js";

/**
 * Month flight prices for the chat's price calendar (docs/WORK_LIST.md, travel T4).
 *
 * - `FlightPrices`: one source of month prices (the cheapest fares per day of a route and month). The one source today
 *   is Travelpayouts' Aviasales Data API (`prices_for_dates`, the user's own free token, kept sealed in the config).
 * - `FlightPriceStore`: a 1 h disk cache per (route, month, currency) in the data folder (capped), and a cooldown after
 *   a 429 that honours `Retry-After` (stale data is served meanwhile when there is any).
 * - `EcbRates`: the second currency, converted here from the ECB's daily reference rates (free, no key, 24 h cache);
 *   when they cannot be had the prices stay in USD only.
 * - `FlightPricesService`: what the `flight_prices` tool calls: fetches the months, builds the calendar and the ranked
 *   options (split-search.ts) and converts the second currency.
 *
 * Privacy: a request carries only the route, the months and the currency, with the token in a header (never in the
 * URL, so it is not in any log); no cookies; nothing goes to KesherAI's cloud. KesherAI never books or pays.
 */

/** One fare as the calendar uses it (the cheapest for its day, or the cheapest direct one). */
export interface Fare {
  /** Departure day as the airline gives it ("2027-03-12"). */
  date: string;
  /** ISO time with the airport's offset ("2027-03-12T06:10:00+02:00"). */
  departAt: string;
  /** Return ticket: the day back. */
  returnDate?: string;
  returnAt?: string;
  /** For all of the trip, in the store's currency. */
  price: number;
  /** IATA airline code. */
  airline: string;
  flightNumber: string;
  /** Connections on the way out (0 = direct). */
  transfers: number;
  /** Return ticket: connections on the way back. */
  returnTransfers?: number;
  /** Flying time out, minutes (when known). */
  minutes?: number;
  /** Airports. */
  origin: string;
  destination: string;
  /** The fare's page on Aviasales (opened later in the incognito browser, T7). */
  url?: string;
}

/** A month of one route. Codes are IATA city or airport codes ("TLV", "ROM"); months are "YYYY-MM". */
export interface MonthQuery {
  from: string;
  to: string;
  month: string;
  /** Return tickets coming back in this month; absent: one-ways. */
  returnMonth?: string;
  /** ISO currency ("USD"). */
  currency: string;
}

/** A source of month prices. */
export interface FlightPrices {
  /** Name for people. */
  readonly label: string;
  /**
   * @returns The cheapest fare per departure day and the cheapest direct one per day.
   * @throws TravelError "http" (with a message safe to show) or "rate-limited" (with `retryAfterMs`).
   */
  month(q: MonthQuery, signal?: AbortSignal): Promise<Fare[]>;
  /**
   * Every fare of the month pair with its return day (up to a thousand, cheapest first, not reduced to one per day):
   * what the date grid is made of. Absent when the source cannot give them.
   */
  pairs?(q: MonthQuery, signal?: AbortSignal): Promise<Fare[]>;
  /** The cheapest fare to each destination from one origin ("anywhere"). Absent when the source cannot give it. */
  anywhere?(q: { from: string; month?: string; currency: string }, signal?: AbortSignal): Promise<AnywhereCity[]>;
}

/** The cheapest known one-way fare to one destination city. */
export interface AnywhereCity {
  /** IATA city code (the airport code when the source gives no city). */
  city: string;
  airport: string;
  date: string;
  price: number;
  airline: string;
  transfers: number;
  url?: string;
}

/** A 429: when to ask again. */
export class RateLimitedError extends TravelError {
  /** @param retryAfterMs - How long to wait. */
  constructor(public readonly retryAfterMs: number) {
    super("rate-limited", `Travelpayouts asked to wait (too many requests); try again in ${Math.ceil(retryAfterMs / 1000)} s.`);
  }
}

/** Per-request timeout. */
export const FLIGHTS_TIMEOUT_MS = 10_000;
/** Wait after a 429 without a `Retry-After`. */
export const DEFAULT_COOLDOWN_MS = 60_000;
/** Longest wait a `Retry-After` may ask for. */
export const MAX_COOLDOWN_MS = 30 * 60_000;
/** The Aviasales Data API endpoint. */
export const TRAVELPAYOUTS_URL = "https://api.travelpayouts.com/aviasales/v3/prices_for_dates";

/**
 * Reads `Retry-After` (seconds or an HTTP date).
 *
 * @param v - The header, if any.
 * @param now - The time, ms.
 * @returns The wait in ms (default when missing or unreadable, capped).
 */
export function retryAfterMs(v: string | null | undefined, now: number): number {
  const t = (v ?? "").trim();
  let ms = DEFAULT_COOLDOWN_MS;
  if (/^\d+$/.test(t)) ms = Number(t) * 1000;
  else if (t && Number.isFinite(Date.parse(t))) ms = Date.parse(t) - now;
  return Math.max(1000, Math.min(MAX_COOLDOWN_MS, ms));
}

/** A request signal that ends after the timeout or when the caller stops. */
function timeoutSignal(signal?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(FLIGHTS_TIMEOUT_MS);
  return signal ? AbortSignal.any([t, signal]) : t;
}

/**
 * Keeps, per departure day, the cheapest fare and the cheapest direct one (so the cache stays small: at most two
 * fares a day).
 *
 * @param fares - Any fares of one route.
 * @returns The kept fares, by day then price.
 */
export function bestPerDay(fares: Fare[]): Fare[] {
  const any = new Map<string, Fare>();
  const direct = new Map<string, Fare>();
  for (const f of fares) {
    if (!(f.price > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(f.date)) continue;
    if (!any.has(f.date) || f.price < any.get(f.date)!.price) any.set(f.date, f);
    if (f.transfers === 0 && (f.returnTransfers ?? 0) === 0 && (!direct.has(f.date) || f.price < direct.get(f.date)!.price)) direct.set(f.date, f);
  }
  const out = [...any.values()];
  for (const f of direct.values()) if (!out.includes(f)) out.push(f);
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.price - b.price);
}

/**
 * Maps one `prices_for_dates` entry.
 *
 * @param raw - The entry.
 * @returns The fare, or undefined when it lacks a price or a departure.
 */
export function parseTravelpayoutsFare(raw: unknown): Fare | undefined {
  const o = obj(raw);
  const price = Number(o.price);
  const departAt = str(o.departure_at);
  if (!(price > 0) || !departAt) return undefined;
  const returnAt = str(o.return_at);
  const link = str(o.link);
  const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : undefined);
  const minutes = num(o.duration_to) ?? num(o.duration);
  const back = num(o.return_transfers);
  return {
    date: departAt.slice(0, 10),
    departAt,
    ...(returnAt ? { returnDate: returnAt.slice(0, 10), returnAt } : {}),
    price,
    airline: str(o.airline).slice(0, 3),
    flightNumber: str(o.flight_number).slice(0, 8),
    transfers: num(o.transfers) ?? 0,
    ...(returnAt && back !== undefined ? { returnTransfers: back } : {}),
    ...(minutes !== undefined ? { minutes } : {}),
    origin: (str(o.origin_airport) || str(o.origin)).toUpperCase(),
    destination: (str(o.destination_airport) || str(o.destination)).toUpperCase(),
    // Only a path on Aviasales' own site becomes a link (never an address from elsewhere).
    ...(link.startsWith("/") && !link.startsWith("//") ? { url: `https://www.aviasales.com${link}` } : {}),
  };
}

/**
 * The Travelpayouts (Aviasales Data API) source: `prices_for_dates` for a whole month, sorted by price, up to 1000
 * fares, reduced to the best per day. Its data are prices people found in the last 48 hours, so they are a guide and
 * the airline's site has the real price.
 *
 * @param o - The user's token and the fetch to use.
 * @returns The source.
 */
export function travelpayouts(o: { token: string; http: HttpFetch; now?: () => number }): FlightPrices {
  const now = o.now ?? Date.now;
  /** One `prices_for_dates` request: the fares as the API gives them (cheapest first). */
  const rows = async (p: URLSearchParams, signal?: AbortSignal): Promise<unknown[]> => {
    const res = await o.http(`${TRAVELPAYOUTS_URL}?${p.toString()}`, { headers: { "X-Access-Token": o.token, Accept: "application/json" }, signal: timeoutSignal(signal) });
    if (res.status === 429) throw new RateLimitedError(retryAfterMs(res.headers?.get("retry-after"), now()));
    if (res.status === 401 || res.status === 403) throw new TravelError("http", "Travelpayouts refused the token (check it in Settings › Travel).");
    if (!res.ok) throw new TravelError("http", `Travelpayouts: HTTP ${res.status}.`);
    const body = obj(await res.json().catch(() => ({})));
    if (body.success === false) throw new TravelError("http", `Travelpayouts: ${str(body.error).slice(0, 160) || "the search failed"}.`);
    return arr(body.data);
  };
  const fares = async (q: MonthQuery, signal?: AbortSignal): Promise<Fare[]> => {
    const p = new URLSearchParams({ origin: q.from, destination: q.to, departure_at: q.month, ...(q.returnMonth ? { return_at: q.returnMonth } : {}), one_way: q.returnMonth ? "false" : "true", direct: "false", sorting: "price", limit: "1000", page: "1", currency: q.currency.toLowerCase() });
    return (await rows(p, signal)).map(parseTravelpayoutsFare).filter((f): f is Fare => !!f);
  };
  return {
    label: "Travelpayouts",
    async month(q, signal) {
      return bestPerDay(await fares(q, signal));
    },
    pairs: fares,
    async anywhere(q, signal) {
      // Origin only with `unique=true`: the API's documented "only origin specified" switch. Not checked with a real
      // token (RESEARCH_LOG 2026-12-23), so the answer is read defensively and de-duplicated here too.
      const p = new URLSearchParams({ origin: q.from, ...(q.month ? { departure_at: q.month } : {}), unique: "true", one_way: "true", direct: "false", sorting: "price", limit: "100", page: "1", currency: q.currency.toLowerCase() });
      return cheapestPerCity(await rows(p, signal), q.from);
    },
  };
}

/**
 * One row per destination city, cheapest first, from raw `prices_for_dates` entries of an origin-only search.
 *
 * @param raw - The entries.
 * @param from - The origin, which is never a destination.
 * @returns The cities (entries without a price, a day or a three-letter destination are dropped).
 */
export function cheapestPerCity(raw: readonly unknown[], from: string): AnywhereCity[] {
  const best = new Map<string, AnywhereCity>();
  for (const entry of raw) {
    const f = parseTravelpayoutsFare(entry);
    if (!f) continue;
    const city = (str(obj(entry).destination) || f.destination).toUpperCase();
    if (!/^[A-Z]{3}$/.test(city) || city === from) continue;
    const had = best.get(city);
    if (had && had.price <= f.price) continue;
    best.set(city, { city, airport: f.destination, date: f.date, price: f.price, airline: f.airline, transfers: f.transfers, ...(f.url ? { url: f.url } : {}) });
  }
  return [...best.values()].sort((a, b) => a.price - b.price);
}

/** What an "anywhere" search gives, as the surface renders it. Prices are in USD. */
export interface AnywhereResult {
  anywhere: true;
  /** The user's date limits: the cities were filtered by them. */
  limits?: DateLimits;
  from: string;
  month?: string;
  currency: "USD";
  second?: { currency: string; rate: number; date: string; stale: boolean } | null;
  cities: AnywhereCity[];
  /** When the prices were fetched, ms. */
  fetchedAt: number;
  stale: boolean;
  source: string;
}

/** How long cached month prices are used without asking again. */
export const FLIGHTS_TTL_MS = 3600_000;
/** Most months kept in the cache file (the oldest go first). */
export const FLIGHTS_CACHE_MAX = 100;

/** What the store gives for a month. */
export interface MonthPrices {
  fares: Fare[];
  /** When they were fetched, ms. */
  fetchedAt: number;
  /** Older than an hour (served during a cooldown). */
  stale: boolean;
}

interface CacheFile {
  v: 1;
  entries: Record<string, { at: number; fares: Fare[] }>;
}

/** Month prices with the 1 h disk cache and the 429 cooldown. */
export class FlightPriceStore {
  private cache: CacheFile | undefined;
  private cooldownUntil = 0;
  private readonly inflight = new Map<string, Promise<MonthPrices>>();

  /**
   * @param file - The cache file in the data folder (none: memory only).
   * @param now - The clock, ms (tests).
   */
  constructor(
    private readonly file?: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** @returns The cache key of a month. */
  static key(q: MonthQuery): string {
    return [q.from, q.to, q.month, q.returnMonth ?? "-", q.currency].join("|").toUpperCase();
  }

  /** @returns Milliseconds left of a cooldown (0: none). */
  cooldownLeft(): number {
    return Math.max(0, this.cooldownUntil - this.now());
  }

  private async load(): Promise<CacheFile> {
    if (this.cache) return this.cache;
    const read = this.file ? await readFile(this.file, "utf8").then((t) => JSON.parse(t) as CacheFile, () => undefined) : undefined;
    this.cache = read && read.v === 1 && read.entries && typeof read.entries === "object" ? read : { v: 1, entries: {} };
    return this.cache;
  }

  private async save(c: CacheFile): Promise<void> {
    const keys = Object.keys(c.entries);
    if (keys.length > FLIGHTS_CACHE_MAX) for (const k of keys.sort((a, b) => c.entries[a]!.at - c.entries[b]!.at).slice(0, keys.length - FLIGHTS_CACHE_MAX)) delete c.entries[k];
    const file = this.file;
    if (!file) return;
    const text = JSON.stringify(c);
    await kesherdSaved(file, "travel-flight-prices", text).then((kept) => (kept ? undefined : writeFileSafe(file, text, { mode: 0o600 }))).catch(() => undefined);
  }

  /**
   * A month's prices: from the cache while under an hour old, else from the source.
   *
   * @param source - Where to ask.
   * @param q - The month.
   * @param signal - Stops the request.
   * @returns The fares.
   * @throws RateLimitedError during a cooldown with nothing cached; the source's errors otherwise.
   */
  async month(source: FlightPrices, q: MonthQuery, signal?: AbortSignal): Promise<MonthPrices> {
    const key = FlightPriceStore.key(q);
    const c = await this.load();
    const hit = c.entries[key];
    if (hit && this.now() - hit.at < FLIGHTS_TTL_MS) return { fares: hit.fares, fetchedAt: hit.at, stale: false };
    const left = this.cooldownLeft();
    if (left > 0) {
      if (hit) return { fares: hit.fares, fetchedAt: hit.at, stale: true };
      throw new RateLimitedError(left);
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const p = (async () => {
      try {
        const fares = await source.month(q, signal);
        const at = this.now();
        c.entries[key] = { at, fares };
        await this.save(c);
        return { fares, fetchedAt: at, stale: false };
      } catch (e) {
        if (e instanceof RateLimitedError) {
          this.cooldownUntil = this.now() + e.retryAfterMs;
          if (hit) return { fares: hit.fares, fetchedAt: hit.at, stale: true };
        }
        throw e;
      }
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}

/** The ECB's daily reference rates (euro based, free, no key). */
export const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
/** A rate table is fresh this long. */
export const ECB_TTL_MS = 24 * 3600_000;
/** An older table is still used when the ECB cannot be reached, up to this age. */
export const ECB_STALE_MAX_MS = 7 * 24 * 3600_000;

/** Units of each currency per euro, as of a day. */
export interface EcbTable {
  date: string;
  fetchedAt: number;
  rates: Record<string, number>;
}

/**
 * Reads the ECB's daily XML (`<Cube time='2026-11-27'><Cube currency='USD' rate='1.0812'/>…`).
 *
 * @param xml - The document.
 * @param now - The time, ms.
 * @returns The table (with EUR = 1), or undefined when it holds no rate.
 */
export function parseEcb(xml: string, now: number): EcbTable | undefined {
  const rates: Record<string, number> = { EUR: 1 };
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g)) {
    const v = Number(m[2]);
    if (v > 0) rates[m[1]!] = v;
  }
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  return Object.keys(rates).length > 1 && date ? { date, fetchedAt: now, rates } : undefined;
}

/** USD to another currency, from the ECB's table with a 24 h cache (memory and a small file). */
export class EcbRates {
  private table: EcbTable | undefined;
  private loaded = false;
  private inflight: Promise<EcbTable | undefined> | undefined;

  /**
   * @param http - `fetch` (a fake in tests).
   * @param file - Where to keep the table between runs (none: memory only).
   * @param now - The clock, ms (tests).
   */
  constructor(
    private readonly http: HttpFetch,
    private readonly file?: string,
    private readonly now: () => number = Date.now,
  ) {}

  private async current(): Promise<{ table: EcbTable; stale: boolean } | undefined> {
    if (!this.loaded) {
      this.loaded = true;
      const t = this.file ? await readFile(this.file, "utf8").then((x) => JSON.parse(x) as EcbTable, () => undefined) : undefined;
      if (t && t.rates && typeof t.fetchedAt === "number" && typeof t.date === "string") this.table = t;
    }
    if (this.table && this.now() - this.table.fetchedAt < ECB_TTL_MS) return { table: this.table, stale: false };
    this.inflight ??= this.fetchTable().finally(() => (this.inflight = undefined));
    const fresh = await this.inflight;
    if (fresh) return { table: fresh, stale: false };
    return this.table && this.now() - this.table.fetchedAt < ECB_STALE_MAX_MS ? { table: this.table, stale: true } : undefined;
  }

  private async fetchTable(): Promise<EcbTable | undefined> {
    try {
      const res = await this.http(ECB_URL, { headers: { Accept: "application/xml" }, signal: timeoutSignal() });
      if (!res.ok) return undefined;
      const t = parseEcb(await res.text(), this.now());
      if (t) {
        this.table = t;
        const file = this.file;
        const text = JSON.stringify(t);
        if (file) await kesherdSaved(file, "travel-ecb-rates", text).then((kept) => (kept ? undefined : writeFileSafe(file, text, { mode: 0o600 }))).catch(() => undefined);
      }
      return t;
    } catch {
      return undefined;
    }
  }

  /**
   * @param currency - ISO code ("ILS").
   * @returns Units of `currency` per one USD, the table's day and whether it is old; undefined when unknown.
   */
  async usdTo(currency: string): Promise<{ rate: number; date: string; stale: boolean } | undefined> {
    const c = currency.toUpperCase();
    if (c === "USD") return { rate: 1, date: "", stale: false };
    const t = await this.current();
    const usd = t?.table.rates.USD;
    const to = t?.table.rates[c];
    return t && usd && to ? { rate: to / usd, date: t.table.date, stale: t.stale } : undefined;
  }
}

/** What the `flight_prices` tool asks. Codes are IATA city or airport codes, months "YYYY-MM". */
export interface FlightPricesQuery {
  from: string;
  to: string;
  month: string;
  returnMonth?: string;
  /** A second currency shown beside USD ("ILS"). */
  currency2?: string;
  /** Hub cities for self-made connections (at most 3). */
  hubs?: string[];
  /** Round trip with set days: the date grid is made around them (`spreadDays` each way, 1-7, default 3) instead of over the whole months. */
  depart?: string;
  back?: string;
  spreadDays?: number;
  /** The user's date limits: nothing outside them is priced, ranked or shown. `depart` without `back` is a one-day question. */
  limits?: DateLimits;
}

/** The user's date limits, "YYYY-MM-DD", all inclusive. */
export interface DateLimits {
  /** The first day he can leave. */
  earliest?: string;
  /** The last day he can leave. */
  latest?: string;
  /** The last day he can fly home. */
  latestReturn?: string;
}

/** @returns Whether a departure on `date` is inside the limits. */
export function mayLeave(date: string, l: DateLimits | undefined): boolean {
  return !l || ((!l.earliest || date >= l.earliest) && (!l.latest || date <= l.latest) && (!l.latestReturn || date <= l.latestReturn));
}

/** @returns Whether a flight home on `date` is inside the limits. */
export function mayReturn(date: string | undefined, l: DateLimits | undefined): boolean {
  return !l?.latestReturn || (!!date && date <= l.latestReturn);
}

/** A day (or a pair of days) with its price. */
export interface PricedDay {
  date: string;
  back?: string;
  price: number;
}

/** @returns The `count` priced days closest to `target`, by date. */
function closest(days: readonly PricedDay[], target: string, back?: string, count = 3): PricedDay[] {
  const far = (d: PricedDay) => Math.abs(dayDiff(target, d.date)) + (back && d.back ? Math.abs(dayDiff(back, d.back)) : 0);
  return [...days].sort((a, b) => far(a) - far(b) || a.price - b.price).slice(0, count).sort((a, b) => a.date.localeCompare(b.date));
}

/** The price calendar and the options, as the chat surface (T1) renders them. Prices are in `currency`. */
export interface FlightPricesResult {
  from: string;
  to: string;
  month: string;
  returnMonth?: string;
  currency: "USD";
  /** The second currency: units per USD and the ECB day; null when it was asked but no rate could be had. */
  second?: { currency: string; rate: number; date: string; stale: boolean } | null;
  calendar: {
    /** One-ways out, per day. */
    out: CalendarDay[];
    /** One-ways back, per day (return trips). */
    back?: CalendarDay[];
    /** Return tickets, per departure day (return trips). */
    roundTrip?: CalendarDay[];
  };
  /** Cheapest first (split-search.ts). */
  options: FlightOption[];
  /** The user's date limits: every price above is inside them. */
  limits?: DateLimits;
  /** The day (or pair) the user asked about; no `price` when nobody has one for it. */
  asked?: { depart: string; back?: string; price?: number };
  /** When the asked day, or every allowed day of the month, has no price: the closest allowed days that do. Not the asked day. */
  nearest?: PricedDay[];
  hubs: string[];
  /** Return trips: the date grid (rows = departure days, columns = return days, cheapest round trip in each cell). */
  grid?: FlightGrid;
  /** Oldest data used, ms. */
  fetchedAt: number;
  /** Some data were older than an hour (served while Travelpayouts asked to wait). */
  stale: boolean;
  /** Parts that failed (a hub), safe to show. */
  errors: string[];
  source: string;
}

/** Runs at most `n` jobs at once, in order. */
async function pool<T>(jobs: Array<() => Promise<T>>, n: number): Promise<Array<PromiseSettledResult<T>>> {
  const out: Array<PromiseSettledResult<T>> = new Array<PromiseSettledResult<T>>(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      out[i] = await jobs[i]!().then((value) => ({ status: "fulfilled", value }) as const, (reason: unknown) => ({ status: "rejected", reason }) as const);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  return out;
}

/** @returns The month after "YYYY-MM". */
export function nextMonth(m: string): string {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}

/** Month prices, the calendar and the split search together (what the tool calls). */
export class FlightPricesService {
  /**
   * @param source - The source for the user's token, or undefined when none is set.
   * @param store - The cache.
   * @param rates - The second currency.
   */
  constructor(
    private readonly source: () => FlightPrices | undefined,
    private readonly store: FlightPriceStore,
    private readonly rates: EcbRates,
  ) {}

  /** @returns Whether a token is set. */
  hasKey(): boolean {
    return !!this.source();
  }

  private readonly pairCache = new Map<string, { at: number; fares: Fare[] }>();

  /** One month pair's fares with their return days, kept for an hour so a second look does not ask again. */
  private async pairs(src: FlightPrices, q: MonthQuery, signal?: AbortSignal): Promise<Fare[]> {
    const key = `${q.from}|${q.to}|${q.month}|${q.returnMonth ?? ""}`;
    const hit = this.pairCache.get(key);
    if (hit && Date.now() - hit.at < FLIGHTS_TTL_MS) return hit.fares;
    const fares = await (src.pairs ?? src.month).call(src, q, signal);
    if (this.pairCache.size >= 40) this.pairCache.delete(this.pairCache.keys().next().value as string);
    this.pairCache.set(key, { at: Date.now(), fares });
    return fares;
  }

  private readonly anywhereCache = new Map<string, { at: number; cities: AnywhereCity[] }>();

  /**
   * The cheapest destinations from an origin, kept for an hour; an older answer is served while the source asks to wait.
   *
   * @param q - The origin, optionally a departure month "YYYY-MM" and a second currency.
   * @param signal - Stops the request.
   * @returns The cities, cheapest first (none when the source has no prices).
   * @throws TravelError "no-key" without a token; the source's errors.
   */
  async anywhere(q: { from: string; month?: string; currency2?: string }, signal?: AbortSignal): Promise<AnywhereResult> {
    const src = this.source();
    if (!src) throw new TravelError("no-key", "No Travelpayouts token is set.");
    if (!src.anywhere) throw new TravelError("unsupported", "This price source cannot search anywhere.");
    const key = `${q.from}|${q.month ?? ""}`;
    let hit = this.anywhereCache.get(key);
    let stale = false;
    if (!hit || Date.now() - hit.at >= FLIGHTS_TTL_MS) {
      try {
        const cities = await src.anywhere({ from: q.from, ...(q.month ? { month: q.month } : {}), currency: "USD" }, signal);
        hit = { at: Date.now(), cities };
        if (this.anywhereCache.size >= 40) this.anywhereCache.delete(this.anywhereCache.keys().next().value as string);
        this.anywhereCache.set(key, hit);
      } catch (e) {
        if (!hit || !(e instanceof RateLimitedError)) throw e;
        stale = true;
      }
    }
    const rate = q.currency2 && q.currency2 !== "USD" ? await this.rates.usdTo(q.currency2).catch(() => undefined) : undefined;
    return {
      anywhere: true,
      from: q.from,
      ...(q.month ? { month: q.month } : {}),
      currency: "USD",
      ...(q.currency2 && q.currency2 !== "USD" ? { second: rate ? { currency: q.currency2, ...rate } : null } : {}),
      cities: hit.cities,
      fetchedAt: hit.at,
      stale,
      source: "Travelpayouts (Aviasales data: prices people found in the last 48 h; the airline's site has the real price)",
    };
  }

  /**
   * The fares of exact days (one way, or a return trip), cheapest first: what the flights search merges with the other
   * sources (Travelpayouts' `prices_for_dates` for those days).
   *
   * @param q - The route and days.
   * @param signal - Stops the request.
   * @returns The fares (none when nobody searched that day lately).
   * @throws TravelError "no-key" without a token; the source's errors.
   */
  async exact(q: { from: string; to: string; depart: string; return?: string }, signal?: AbortSignal): Promise<Fare[]> {
    const src = this.source();
    if (!src) throw new TravelError("no-key", "No Travelpayouts token is set.");
    const fares = await this.pairs(src, { from: q.from, to: q.to, month: q.depart, ...(q.return ? { returnMonth: q.return } : {}), currency: "USD" }, signal);
    return fares.filter((f) => f.date === q.depart && (!q.return || f.returnDate === q.return)).sort((a, b) => a.price - b.price);
  }

  /**
   * The date grid of a return trip from Travelpayouts' fares: one request for each departure month against each return
   * month on the axes (at most four).
   *
   * @param g - The route and either the chosen days with a spread or the two months.
   * @param signal - Stops the requests.
   * @param extra - Entries from other sources (the browser's pages) to put in the same grid.
   * @returns The grid and the parts that failed.
   * @throws TravelError "no-key" without a token; the first error when every request failed.
   */
  async grid(g: { from: string; to: string; currency2?: string; limits?: DateLimits } & ({ depart: string; back: string; spread?: number } | { month: string; returnMonth: string }), signal?: AbortSignal, extra: readonly GridEntry[] = []): Promise<{ grid: FlightGrid; errors: string[]; fetchedAt: number; second?: { currency: string; rate: number; date: string; stale: boolean } | null }> {
    const src = this.source();
    if (!src) throw new TravelError("no-key", "No Travelpayouts token is set.");
    const today = new Date().toISOString().slice(0, 10);
    const axes = gridAxes("depart" in g ? { depart: g.depart, back: g.back, spread: g.spread ?? 3, today } : { month: g.month, returnMonth: g.returnMonth, today });
    axes.departDates = axes.departDates.filter((d) => mayLeave(d, g.limits));
    const first = axes.departDates[0];
    axes.returnDates = axes.returnDates.filter((d) => mayReturn(d, g.limits) && (!g.limits || (!!first && d > first)));
    const depMonths = monthsOf(axes.departDates);
    const retMonths = monthsOf(axes.returnDates);
    const jobs = depMonths.flatMap((dm) => retMonths.filter((rm) => rm >= dm).map((rm) => () => this.pairs(src, { from: g.from, to: g.to, month: dm, returnMonth: rm, currency: "USD" }, signal)));
    const settled = await pool(jobs, 3);
    const errors: string[] = [];
    const entries: GridEntry[] = [...extra];
    for (const r of settled) {
      if (r.status === "rejected") errors.push(r.reason instanceof TravelError ? r.reason.message : "Travelpayouts: the grid prices failed.");
      else for (const f of r.value) if (f.returnDate) entries.push({ depart: f.date, back: f.returnDate, price: f.price, source: "travelpayouts", transfers: f.transfers, airline: f.airline, ...(f.url ? { url: f.url } : {}) });
    }
    if (settled.length && settled.every((r) => r.status === "rejected")) throw (settled[0] as PromiseRejectedResult).reason;
    const chosen = "depart" in g ? { depart: g.depart, back: g.back } : undefined;
    const rate = g.currency2 && g.currency2 !== "USD" ? await this.rates.usdTo(g.currency2).catch(() => undefined) : undefined;
    return { grid: buildGrid(axes, entries, chosen), errors: [...new Set(errors)], fetchedAt: Date.now(), ...(g.currency2 && g.currency2 !== "USD" ? { second: rate ? { currency: g.currency2, ...rate } : null } : {}) };
  }

  /**
   * The calendar and the ranked options for a route and month.
   *
   * @param q - A checked query (see `cleanFlightPricesQuery` in tools.ts).
   * @param signal - Stops the requests.
   * @returns The result.
   * @throws TravelError "no-key" without a token; the source's errors when the main month fails.
   */
  async search(q: FlightPricesQuery, signal?: AbortSignal): Promise<FlightPricesResult> {
    const src = this.source();
    if (!src) throw new TravelError("no-key", "No Travelpayouts token is set.");
    const ask = (from: string, to: string, month: string, returnMonth?: string) => () => this.store.month(src, { from, to, month, ...(returnMonth ? { returnMonth } : {}), currency: "USD" }, signal);
    const back = q.returnMonth;
    const main = [ask(q.from, q.to, q.month), ...(back ? [ask(q.from, q.to, q.month, back), ask(q.to, q.from, back)] : [])];
    const hubs = q.hubs ?? [];
    // The second ticket may leave the hub up to 3 days later, so near the month's end it may be in the next month.
    const hubJobs = hubs.flatMap((h) => [ask(q.from, h, q.month), ask(h, q.to, q.month), ask(h, q.to, nextMonth(q.month))]);
    const [settled, rate] = await Promise.all([pool([...main, ...hubJobs], 3), q.currency2 && q.currency2 !== "USD" ? this.rates.usdTo(q.currency2) : Promise.resolve(undefined)]);
    const first = settled[0]!;
    if (first.status === "rejected") throw first.reason;
    const got = (i: number): MonthPrices | undefined => (settled[i]?.status === "fulfilled" ? (settled[i] as PromiseFulfilledResult<MonthPrices>).value : undefined);
    const errors: string[] = [];
    const used: MonthPrices[] = [];
    const take = (i: number, what: string): Fare[] => {
      const r = settled[i];
      if (r?.status === "rejected") errors.push(`${what}: ${r.reason instanceof TravelError ? r.reason.message : "failed"}`);
      const v = got(i);
      if (v) used.push(v);
      return v?.fares ?? [];
    };
    const l = q.limits;
    const leaving = (fares: Fare[]) => fares.filter((f) => mayLeave(f.date, l));
    const comingHome = (fares: Fare[]) => fares.filter((f) => mayReturn(f.date, l) && (!l?.earliest || f.date >= l.earliest));
    const out = leaving(take(0, `${q.from}→${q.to}`));
    const roundTrips = back ? leaving(take(1, `${q.from}⇄${q.to}`)).filter((f) => mayReturn(f.returnDate, l)) : undefined;
    const backFares = back ? comingHome(take(2, `${q.to}→${q.from}`)) : undefined;
    const hubData = hubs.map((hub, k) => {
      const i = main.length + k * 3;
      return { hub, first: leaving(take(i, `${q.from}→${hub}`)), second: [...take(i + 1, `${hub}→${q.to}`), ...take(i + 2, `${hub}→${q.to} (${nextMonth(q.month)})`)].filter((f) => mayReturn(f.date, l)) };
    });
    // A return trip also gets its date grid (a failure here never fails the calendar).
    let grid: FlightGrid | undefined;
    if (back && src.pairs) {
      try {
        const g = await this.grid({ from: q.from, to: q.to, ...(l ? { limits: l } : {}), ...(q.depart && q.back ? { depart: q.depart, back: q.back, ...(q.spreadDays ? { spread: q.spreadDays } : {}) } : { month: q.month, returnMonth: back }) }, signal);
        grid = g.grid;
        errors.push(...g.errors);
      } catch (e) {
        errors.push(e instanceof TravelError ? e.message : "The date grid failed.");
      }
    }
    const split = (day?: string) => {
      const on = (fares: Fare[]) => (day ? fares.filter((f) => f.date === day) : fares);
      return splitSearch({ from: q.from, to: q.to, returnTrip: !!back, out: on(out), ...(backFares ? { back: backFares } : {}), ...(roundTrips ? { roundTrips: on(roundTrips) } : {}), hubs: hubData.map((h) => ({ ...h, first: on(h.first) })) });
    };
    let options = split();
    // A day he named: its own options are kept even when other days are cheaper.
    if (q.depart) {
      const key = (o: FlightOption) => JSON.stringify(o.legs);
      const seen = new Set(options.map(key));
      options = [...options, ...split(q.depart).filter((o) => !seen.has(key(o)))].sort((a, b) => a.total - b.total);
    }
    const outDays = monthCalendar(out);
    let asked: FlightPricesResult["asked"];
    let nearest: PricedDay[] | undefined;
    if (q.depart) {
      // A pair of days: the grid's cell or tickets for exactly those days. One day: the cheapest trip leaving then.
      const pairs: PricedDay[] = q.back
        ? [
            ...Object.entries(grid?.cells ?? {}).map(([k, c]) => ({ date: k.slice(0, 10), back: k.slice(11), price: c.price })),
            ...options.flatMap((o) => {
              const last = o.legs[o.legs.length - 1]!;
              const home = o.legs[0]!.returnDate ?? (last.from === q.to ? last.date : undefined);
              return home ? [{ date: o.legs[0]!.date, back: home, price: o.total }] : [];
            }),
          ]
        : back
          ? options.map((o) => ({ date: o.legs[0]!.date, price: o.total }))
          : outDays.map((d) => ({ date: d.date, price: d.price }));
      const exact = pairs.filter((p) => p.date === q.depart && p.back === q.back).sort((a, b) => a.price - b.price)[0];
      asked = { depart: q.depart, ...(q.back ? { back: q.back } : {}), ...(exact ? { price: exact.price } : {}) };
      if (!exact && pairs.length) nearest = closest(pairs, q.depart, q.back);
    }
    // Nothing allowed in this month: look in the month next to it that the limits allow.
    const target = q.depart ?? l?.earliest ?? l?.latest;
    if (l && !outDays.length && !nearest && target) {
      let m = nextMonth(q.month);
      if (l.earliest && m < l.earliest.slice(0, 7)) m = l.earliest.slice(0, 7);
      if (l.latest && l.latest.slice(0, 7) < q.month) m = l.latest.slice(0, 7);
      if (mayLeave(`${m}-01`, { latest: l.latest, latestReturn: l.latestReturn })) {
        try {
          const other = monthCalendar(leaving((await ask(q.from, q.to, m)()).fares));
          if (other.length) nearest = closest(other.map((d) => ({ date: d.date, price: d.price })), target);
        } catch (e) {
          errors.push(e instanceof TravelError ? e.message : `${m}: failed`);
        }
      }
    }
    return {
      from: q.from,
      to: q.to,
      month: q.month,
      ...(back ? { returnMonth: back } : {}),
      currency: "USD",
      ...(q.currency2 && q.currency2 !== "USD" ? { second: rate ? { currency: q.currency2, ...rate } : null } : {}),
      calendar: { out: outDays, ...(back ? { back: monthCalendar(backFares ?? []), roundTrip: monthCalendar(roundTrips ?? []) } : {}) },
      options,
      ...(l ? { limits: l } : {}),
      ...(asked ? { asked } : {}),
      ...(nearest ? { nearest } : {}),
      hubs,
      ...(grid ? { grid } : {}),
      fetchedAt: Math.min(...used.map((u) => u.fetchedAt)),
      stale: used.some((u) => u.stale),
      errors,
      source: "Travelpayouts (Aviasales data: prices people found in the last 48 h; the airline's site has the real price)",
    };
  }
}
