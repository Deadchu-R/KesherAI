/**
 * Flights from the public search sites (Google Flights, Skyscanner, Kayak), the same way stays and tours are read
 * (stays.ts, site-read.ts): no API and no key.
 *
 * 1. {@link flightSiteLinks} builds each site's public search page with the airports, dates and passengers;
 * 2. when KesherAI's private browser is there (the desktop app), {@link FlightSiteSearch} reads ONE results page per site
 *    in the model's own private tab (never the user's tab; no login, no clicks, no further pages; the same address is
 *    not read again within 10 minutes) and {@link extractFlightRows} takes airline, times, stops, duration, price and
 *    link from the page text;
 * 3. {@link mergeFlightRows} puts them together with the airline-API offers and the Travelpayouts price of the day,
 *    ranks them by price and keeps each row's source, so the user sees where every price came from.
 *
 * Without the Travelpayouts key and the airline keys these pages are the main source. Without the private browser (the
 * phone alone) only the links come back. KesherAI never books. Pure apart from the reader the caller gives, so it runs
 * in tests on small synthetic pages.
 */
import type { FlightGrid } from "./flight-grid.js";
import type { EcbRates } from "./flights.js";
import { moneyIn, onSite, pageLines, ReadCache, shortId, type PageRead, type PrivateReader } from "./site-read.js";
import { passengersText, type FlightOffer, type FlightQuery, type Layover } from "./types.js";
import { metroOf } from "./metro.js";

/** The sites whose pages are read. */
export type FlightSite = "google" | "skyscanner" | "kayak";
export const FLIGHT_SITES: readonly FlightSite[] = ["google", "skyscanner", "kayak"];

/** Where a row came from: an airline API (the user's key), Travelpayouts' prices, or one of the sites' pages. */
export type FlightSource = "amadeus" | "duffel" | "travelpayouts" | FlightSite;

/** The public search page of one site. */
export interface FlightSiteLink {
  site: FlightSite;
  url: string;
}

/** One direction of a row. Times are "HH:MM" local; unknown parts are left out. */
export interface RowLeg {
  depart?: string;
  arrive?: string;
  /** Connections (0 = direct). */
  stops: number;
  minutes?: number;
  /** Where each connection is and how long it waits (airline APIs give it; the sites' pages do not yet). */
  layovers?: Layover[];
}

/** One flight option from any source. */
export interface FlightRow {
  id: string;
  source: FlightSource;
  /** The airline's name as the source gives it ("" when it does not say). */
  airline: string;
  /** El Al, Israir or Arkia. */
  israeli?: boolean;
  out: RowLeg;
  back?: RowLeg;
  /** The price as the source shows it (a site: per the page, usually per passenger). */
  price: number;
  currency: string;
  /** The same price in shekels, when a rate is known. */
  ils?: number;
  /** A checked bag is included (true), not included (false); absent when the source does not say. */
  bags?: boolean;
  /** A page to open (https, on the source's own site); never a booking made by KesherAI. */
  url?: string;
}

/** What the merged flights search gives the chat and the page. */
export interface FlightRowsResult {
  query: FlightQuery;
  /** Cheapest first. */
  rows: FlightRow[];
  /** The sites' public search pages (always given). */
  links: FlightSiteLink[];
  /** Which sources gave rows, in the order they answered. */
  used: FlightSource[];
  /** Why the sites were not read, when they were not: no-browser, blocked, stopped, error, empty; "" when read. */
  readNote: string;
  /** Safe to show: parts that failed. */
  errors: string[];
  /** A return trip: the date grid around the days (Travelpayouts' prices, the sites' price for the asked pair). */
  grid?: FlightGrid;
  fetchedAt: number;
}

const HOSTS: Record<FlightSite, readonly string[]> = { google: ["google.com"], skyscanner: ["skyscanner.com", "skyscanner.net"], kayak: ["kayak.com"] };

/** @returns "270310" for 2027-03-10 (Skyscanner's date). */
const yymmdd = (d: string): string => d.slice(2, 4) + d.slice(5, 7) + d.slice(8, 10);

/**
 * The public search pages of the three sites for one query (https, only on each site's own host).
 *
 * @param q - A checked flight query.
 * @returns One link per site.
 */
export function flightSiteLinks(q: FlightQuery): FlightSiteLink[] {
  const cabin = q.cabin === "premium_economy" ? "premiumeconomy" : q.cabin;
  // Children by age: Skyscanner takes the ages joined by "|"; Kayak "children-8-1L" (1L = a lap infant under 2).
  const kids = q.childAges ?? [];
  // Nearby airports: Google reads a city's name as all its airports, Kayak takes "LHR,nearby", Skyscanner its two "alts" flags.
  const place = (c: string): string => (q.nearby && metroOf(c)?.name) || c;
  const kay = (c: string): string => (q.nearby ? `${c},nearby` : c);
  const text = `Flights from ${place(q.from)} to ${place(q.to)} on ${q.depart}${q.return ? ` through ${q.return}` : ""} for ${passengersText(q)}${q.cabin === "economy" ? "" : ` ${q.cabin.replace("_", " ")}`}`;
  const google = `https://www.google.com/travel/flights?q=${encodeURIComponent(text)}&curr=USD&hl=en`;
  const skyscanner = `https://www.skyscanner.com/transport/flights/${q.from.toLowerCase()}/${q.to.toLowerCase()}/${yymmdd(q.depart)}/${q.return ? `${yymmdd(q.return)}/` : ""}?adultsv2=${q.adults}${kids.length ? `&childrenv2=${kids.join("|")}` : ""}&cabinclass=${cabin}&currency=USD&rtn=${q.return ? 1 : 0}${q.nearby ? "&outboundaltsenabled=true&inboundaltsenabled=true" : ""}`;
  const kayak = `https://www.kayak.com/flights/${kay(q.from)}-${kay(q.to)}/${q.depart}${q.return ? `/${q.return}` : ""}/${q.adults}adults${kids.length ? `/children-${kids.map((a) => (a < 2 ? "1L" : String(a))).join("-")}` : ""}${q.cabin === "economy" ? "" : `/${cabin}`}?sort=price_a&currency=USD`;
  return [{ site: "google", url: google }, { site: "skyscanner", url: skyscanner }, { site: "kayak", url: kayak }];
}

/** A time such as "6:10 AM" or "18:05" as "HH:MM". */
function clock(t: string, ampm?: string): string {
  const [h, m] = t.split(":") as [string, string];
  let hh = Number(h);
  const p = ampm?.toLowerCase().replace(/\./g, "");
  if (p === "pm" && hh < 12) hh += 12;
  if (p === "am" && hh === 12) hh = 0;
  return `${String(hh).padStart(2, "0")}:${m}`;
}

const TIMES = /(\d{1,2}:\d{2})\s*([ap]\.?m\.?)?\s*[–—−-]\s*(\d{1,2}:\d{2})\s*([ap]\.?m\.?)?\s*(\+\d)?/i;
/** Words that are not an airline's name. */
const NOT_AIRLINE = /^(nonstop|non-stop|direct|\d+ stops?|round ?trip|one ?way|best|cheapest|fastest|sponsored|ad|select|book|view deal|deal|from|per person|total|price|flight|flights|overnight|bags?)\b/i;
const ROUTE = /^[A-Z]{3}\s*[–—-]\s*[A-Z]{3}$/;

/** @returns Minutes from "3 hr 55 min", "3h 55m" or "5h", else undefined. */
export function durationIn(line: string): number | undefined {
  const m = /(\d{1,2})\s*(?:h|hr|hrs|hours?)\b(?:\s*(\d{1,2})\s*(?:m|min|mins|minutes?)\b)?/i.exec(line);
  if (m) return Number(m[1]) * 60 + Number(m[2] ?? 0);
  const only = /^(\d{2,3})\s*(?:m|min|mins)$/i.exec(line.trim());
  return only ? Number(only[1]) : undefined;
}

/** @returns 0 for "Nonstop" / "Direct", n for "n stops" / "n stop", else undefined. */
export function stopsIn(line: string): number | undefined {
  if (/\b(non-?stop|direct)\b/i.test(line)) return 0;
  const m = /\b(\d)\s*stops?\b/i.exec(line);
  return m ? Number(m[1]) : undefined;
}

/** An unconverted row read from a page: the price as the page showed it. */
export interface RawFlightRow extends Omit<FlightRow, "ils" | "price" | "currency"> {
  price?: number;
  currency?: string;
}

/**
 * Takes the flight options out of one results page: each line with a time range ("06:10 – 09:05") starts an option that
 * goes on to the next such line; its airline, stops, duration and price are the lines in between. For a return trip a
 * leg with no price pairs with the priced leg after it (the card shows one price for both). An option with no price
 * is dropped. The link is the site's own search page: the page's deep links carry tracking and are not trusted.
 *
 * @param site - Which site the page is from.
 * @param page - The page as the private browser read it.
 * @param q - The query (a return trip pairs legs).
 * @param pageUrl - The search page that was read (what an option opens).
 * @returns The options in page order, at most 12.
 */
export function extractFlightRows(site: FlightSite, page: PageRead, q: FlightQuery, pageUrl: string): RawFlightRow[] {
  const lines = pageLines(page.text);
  const starts = lines.map((l, i) => (TIMES.test(l) ? i : -1)).filter((i) => i >= 0);
  const legs = starts.map((at, k) => {
    const block = lines.slice(at, Math.min(starts[k + 1] ?? lines.length, at + 12));
    const t = TIMES.exec(block[0]!)!;
    const leg: RowLeg = { depart: clock(t[1]!, t[2]), arrive: clock(t[3]!, t[4]), stops: 0 };
    let stops: number | undefined;
    let airline = "";
    for (const [i, l] of block.entries()) {
      const rest = (i === 0 ? l.replace(TIMES, "") : l).trim();
      const d = durationIn(rest);
      if (d !== undefined && leg.minutes === undefined) leg.minutes = d;
      stops ??= stopsIn(rest);
      if (!airline && rest && !/\d/.test(rest) && rest.length >= 2 && rest.length <= 40 && !NOT_AIRLINE.test(rest) && !ROUTE.test(rest)) airline = rest;
    }
    leg.stops = stops ?? 0;
    const price = block.flatMap((l) => moneyIn(l)).find((m) => m.amount >= 20);
    return { leg, airline, price };
  });
  const out: RawFlightRow[] = [];
  const seen = new Set<string>();
  const push = (r: RawFlightRow) => {
    if (r.price === undefined || out.length >= 12 || seen.has(r.id)) return;
    seen.add(r.id);
    out.push(r);
  };
  for (let i = 0; i < legs.length; i++) {
    const a = legs[i]!;
    const b = legs[i + 1];
    const paired = !!q.return && !a.price && !!b?.price;
    const priced = paired ? b : a;
    const row: RawFlightRow = { id: "", source: site, airline: a.airline || (paired ? b!.airline : ""), out: a.leg, ...(paired ? { back: b!.leg } : {}), ...(priced.price ? { price: priced.price.amount, currency: priced.price.currency } : {}), url: pageUrl };
    row.id = `${site}-${shortId(`${row.airline}|${row.out.depart}|${row.out.arrive}|${row.back?.depart ?? ""}|${row.price ?? ""}`)}`;
    push(row);
    if (paired) i++;
  }
  return out;
}

/** What {@link FlightSiteSearch} needs. */
export interface FlightSiteDeps {
  /** The private browser's reader, when there is one (the desktop app); read at each search. */
  reader: () => PrivateReader | undefined;
  /** ECB rates, to turn a page's other currency into USD. */
  rates: EcbRates;
  /** Says what was read, for the browser's activity log (host, whether a page came, a note). */
  log?: (host: string, ok: boolean, note: string) => void;
  now?: () => number;
}

/** What one read of the sites gives. */
export interface FlightSiteResult {
  links: FlightSiteLink[];
  /** Rows in USD. */
  rows: FlightRow[];
  /** Whether any page gave a row. */
  read: boolean;
  /** Why not, when not: no-browser, blocked, stopped, error, empty. */
  note: string;
}

/** Reads the flight sites' first results pages, once each, in the private browser. */
export class FlightSiteSearch {
  private readonly cache: ReadCache<RawFlightRow[]>;

  /** @param d - The reader, the rates and the clock. */
  constructor(private readonly d: FlightSiteDeps) {
    this.cache = new ReadCache(d.now);
  }

  /** @returns Whether the private browser is there to read pages. */
  canRead(): boolean {
    return !!this.d.reader();
  }

  /** @returns Shekels per dollar (ECB), or undefined when no rate can be had. */
  async ilsPerUsd(): Promise<number | undefined> {
    return (await this.d.rates.usdTo("ILS").catch(() => undefined))?.rate;
  }

  /**
   * Reads one page per wanted site (one after the other, so the private tab is never shared) and converts to USD.
   *
   * @param q - The checked query.
   * @param sites - Which sites to read (all by default).
   * @param signal - Abort (the chat's Stop).
   */
  async search(q: FlightQuery, sites: readonly FlightSite[] = FLIGHT_SITES, signal?: AbortSignal): Promise<FlightSiteResult> {
    const links = flightSiteLinks(q);
    const reader = this.d.reader();
    const rows: FlightRow[] = [];
    let note = reader ? "" : "no-browser";
    let read = false;
    if (reader) {
      for (const l of links) {
        if (!sites.includes(l.site)) continue;
        if (signal?.aborted) {
          note ||= "stopped";
          break;
        }
        let raw = this.cache.get(l.url);
        if (!raw) {
          const host = new URL(l.url).hostname;
          try {
            const page = await reader(l.url, signal);
            // A page that is not on the site's own host (a redirect, a sign-in wall elsewhere) is not read.
            const ok = page && onSite(page.url, HOSTS[l.site]);
            raw = ok ? extractFlightRows(l.site, page, q, l.url) : [];
            if (!ok) note ||= "blocked";
            this.d.log?.(host, !!ok, raw.length ? `${raw.length} flights` : "no results read");
            if (ok) this.cache.set(l.url, raw);
          } catch (e) {
            note = signal?.aborted ? "stopped" : "error";
            this.d.log?.(host, false, (e as Error).message.slice(0, 80));
            continue;
          }
        }
        if (raw.length) read = true;
        for (const r of raw) {
          const row = await this.toUsd(r);
          if (row) rows.push(row);
        }
      }
      if (!read && !note) note = "empty";
    }
    return { links, rows, read, note: read ? "" : note };
  }

  /** Converts a row whose page showed another currency to USD; a row with no price or no rate is dropped. */
  private async toUsd(r: RawFlightRow): Promise<FlightRow | undefined> {
    if (r.price === undefined || !r.currency) return undefined;
    const { price, currency, ...rest } = r;
    if (currency === "USD") return { ...rest, price, currency: "USD" };
    const rate = await this.d.rates.usdTo(currency).catch(() => undefined);
    return rate && rate.rate > 0 ? { ...rest, price: Math.round((price / rate.rate) * 100) / 100, currency: "USD" } : undefined;
  }
}

/** @returns "HH:MM" from a provider's local ISO time ("2027-03-12T06:10:00"). */
const hhmm = (iso: string): string | undefined => /T(\d{2}:\d{2})/.exec(iso)?.[1];

/**
 * An airline-API offer as a row.
 *
 * @param o - The provider's offer (the price for all passengers, in its currency, with the shekel price when known).
 */
export function rowFromOffer(o: FlightOffer): FlightRow {
  const leg = (l: FlightOffer["out"]): RowLeg => ({ ...(hhmm(l.departAt) ? { depart: hhmm(l.departAt)! } : {}), ...(hhmm(l.arriveAt) ? { arrive: hhmm(l.arriveAt)! } : {}), stops: l.stops, ...(l.minutes !== undefined ? { minutes: l.minutes } : {}), ...(l.layovers?.length ? { layovers: l.layovers } : {}) });
  return { id: `${o.provider}-${o.id}`, source: o.provider, airline: `${o.airlineName} ${o.airline}`.trim(), ...(o.israeli ? { israeli: true } : {}), out: leg(o.out), ...(o.back ? { back: leg(o.back) } : {}), price: o.price, currency: o.currency, ...(o.ils !== undefined ? { ils: o.ils } : {}), ...(o.checkedBags !== undefined ? { bags: o.checkedBags } : {}) };
}

/**
 * Puts the rows of every source together, cheapest first. A row with a shekel price (or a USD price and a rate) sorts by
 * it; one with neither goes last. A row two sources both found (same airline and times) is kept once: the cheaper one.
 *
 * @param groups - The rows of each source, in the order they should win a duplicate (airline APIs first).
 * @param ilsPerUsd - Shekels per dollar, to put the USD rows in shekels (undefined: no rate).
 * @returns The merged rows; USD rows get `ils` when there is a rate.
 */
export function mergeFlightRows(groups: readonly (readonly FlightRow[])[], ilsPerUsd?: number): FlightRow[] {
  const at = new Map<string, number>();
  const merged: FlightRow[] = [];
  const worth = (r: FlightRow) => r.ils ?? Infinity;
  for (const g of groups) {
    for (const r of g) {
      const ils = r.ils ?? (r.currency === "USD" && ilsPerUsd ? Math.round(r.price * ilsPerUsd) : undefined);
      const row = ils !== undefined ? { ...r, ils } : r;
      const key = `${r.airline.toLowerCase()}|${r.out.depart ?? ""}|${r.out.arrive ?? ""}|${r.back?.depart ?? ""}`;
      // Only rows that name their times can be the same flight; a day price from Travelpayouts never matches.
      const i = r.out.depart ? at.get(key) : undefined;
      if (i !== undefined) {
        if (worth(row) < worth(merged[i]!)) merged[i] = row;
        continue;
      }
      if (r.out.depart) at.set(key, merged.length);
      merged.push(row);
    }
  }
  return merged.sort((a, b) => worth(a) - worth(b) || (a.currency === b.currency ? a.price - b.price : 0));
}

const SOURCE_NAME: Record<FlightSource, string> = { amadeus: "Amadeus", duffel: "Duffel", travelpayouts: "Travelpayouts", google: "Google Flights", skyscanner: "Skyscanner", kayak: "Kayak" };
/** @returns The source's name for people. */
export const sourceName = (s: FlightSource): string => SOURCE_NAME[s];

const legText = (l: RowLeg): string => [l.depart ? (l.arrive ? `${l.depart}-${l.arrive}` : l.depart) : "", l.stops === 0 ? "direct" : `${l.stops} stop${l.stops === 1 ? "" : "s"}`, l.minutes !== undefined ? `${Math.floor(l.minutes / 60)}h${String(l.minutes % 60).padStart(2, "0")}` : ""].filter(Boolean).join(" ");

/**
 * The merged search as text for the model (and the chat): a table with each row's source, then what was and was not read.
 *
 * @param r - The result.
 * @param max - The most rows shown.
 */
export function flightRowsText(r: FlightRowsResult, max = 10): string {
  const q = r.query;
  const lines = [`Flights ${q.from} -> ${q.to}${q.nearby ? " (+ nearby airports)" : ""} · ${q.depart}${q.return ? ` to ${q.return}` : " one way"} · ${passengersText(q)} · sources: ${r.used.map(sourceName).join(", ") || "none gave prices"}`];
  if (!r.rows.length) lines.push("No flights found.");
  else {
    lines.push("| # | Source | Airline | Out | Back | Price |", "| - | - | - | - | - | - |");
    r.rows.slice(0, max).forEach((o, i) => lines.push(`| ${i + 1} | ${sourceName(o.source)} | ${o.airline || "-"}${o.israeli ? " ★" : ""} | ${legText(o.out)} | ${o.back ? legText(o.back) : "-"} | ${o.currency === "USD" ? "$" : ""}${Math.round(o.price)}${o.currency === "USD" ? "" : ` ${o.currency}`}${o.ils !== undefined ? ` (₪${o.ils})` : ""} |`));
    if (r.rows.length > max) lines.push(`(${r.rows.length - max} more not shown)`);
    lines.push("Page prices are as the site shows them (usually per passenger); airline API prices are for all passengers. The site has the real price.");
  }
  if (r.readNote === "no-browser") lines.push("KesherAI's private browser is not available on this computer, so the sites were not read: the search links are given.");
  else if (r.readNote === "blocked") lines.push("A site would not show its results page to the private browser (a robot check or an error).");
  else if (r.readNote === "stopped") lines.push("The user stopped the search.");
  else if (r.readNote === "error") lines.push("Reading a results page failed.");
  else if (r.readNote === "empty") lines.push("No flights could be read from the results pages.");
  if (r.errors.length) lines.push(`Not found: ${r.errors.join("; ")}`);
  lines.push("You only search: never book or pay.");
  return lines.join("\n");
}
