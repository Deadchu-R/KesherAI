/**
 * Stays search (chat tool `stay_search`, WORK_LIST travel T2 + T6): hotels, hostels, dorms and apartments, a system of
 * its own, never mixed with flights. There is no free or approval-free affiliate API for Booking.com or Hostelworld, so:
 *
 * 1. {@link stayLinks} builds the public search pages of both sites with the dates, guests and filters;
 * 2. when KesherAI's private browser is there (the desktop app), {@link StaySearchService} reads each site's first
 *    results page once in a fresh private session (no login, no clicks, no further pages; the same address is not read
 *    again within 10 minutes) and {@link extractStays} takes name, price, rating, distance and link from it;
 * 3. {@link rankStays} orders the cards by what the user needs (cheapest, or closest to a named place) and marks the
 *    nearest, the cheapest and the best balance.
 *
 * Without the private browser (the phone alone, no desktop app) only the links come back. KesherAI never books.
 * Prices are asked in USD and converted from what the page shows when it shows another currency.
 */
import { EcbRates } from "./flights.js";
import { TravelError } from "./types.js";
import { blocksFor, distanceIn, freeCancelIn, moneyIn, onSite, PRICE_TEXT, type Money, pageLines, pageLinks, ratingIn, ReadCache, reviewsIn, shortId, type PageRead, type PrivateReader } from "./site-read.js";

/** The kinds of stay the user can ask for. */
export type StayType = "hotel" | "hostel" | "apartment" | "any";

/** What `stay_search` asks (checked by {@link cleanStaySearch}). */
export interface StaySearchQuery {
  city: string;
  /** An area of the city (e.g. "Trastevere"), kept in the search text. */
  area?: string;
  /** A place the stay should be close to (e.g. "Colosseum"): ranks by distance and is the booking site's centre. */
  near?: string;
  checkin: string;
  checkout: string;
  nights: number;
  guests: number;
  type: StayType;
  /** Highest price per night, USD. */
  maxPrice?: number;
  /** A second currency shown beside USD (ECB rate), "ILS" and the like. */
  currency2?: string;
}

/** The sites a stay card comes from. */
export type StaySite = "booking" | "hostelworld";

/** The sites a search links to: the read ones and the link-only ones (Airbnb, Agoda, Hotels.com). */
export type StayLinkSite = StaySite | "airbnb" | "agoda" | "hotels";

/** The public search page of one site. */
export interface StayLink {
  site: StayLinkSite;
  url: string;
}

/** One stay found on a results page. Prices are USD. */
export interface StayCard {
  id: string;
  site: StaySite;
  name: string;
  kind: "hotel" | "hostel" | "apartment";
  /** A bed in a shared dorm, a private room, or not known. */
  room: "dorm" | "private" | "unknown";
  perNight?: number;
  total?: number;
  /** 0-10. */
  rating?: number;
  reviews?: number;
  /** Metres from the centre or the named place, and the page's own words for it. */
  distanceM?: number;
  distanceText?: string;
  freeCancel?: boolean;
  /** The stay's page on its site (https, the site's own host). */
  url: string;
}

/** What the surface shows (the `surface.data` of kind `stays`). */
export interface StaysResult {
  query: StaySearchQuery;
  links: StayLink[];
  stays: StayCard[];
  /** The best by distance, price and balance: indexes into `stays`. */
  picks: { near?: number; cheap?: number; balanced?: number };
  /** Whether at least one results page was read (false: the links are all there is). */
  read: boolean;
  /** Why nothing was read ("no-browser", "blocked", "empty", "error") or the empty string. */
  readNote: string;
  second?: { currency: string; rate: number; date: string; stale: boolean } | null;
  fetchedAt: number;
}

const SITES: Record<StaySite, readonly string[]> = { booking: ["booking.com"], hostelworld: ["hostelworld.com"] };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** @returns The text trimmed, without control characters, cut to `max` (or undefined when empty). */
function clean(v: unknown, max: number): string | undefined {
  const s = String(v ?? "").replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return s || undefined;
}

/** @returns Days between two "YYYY-MM-DD" dates, or NaN. */
function nightsBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Checks and cleans a `stay_search` input.
 *
 * @param raw - What the model gave.
 * @param now - The time, ms.
 * @returns The query.
 * @throws TravelError "bad-input" with what to fix.
 */
export function cleanStaySearch(raw: Record<string, unknown>, now: number = Date.now()): StaySearchQuery {
  const city = clean(raw.city, 80);
  if (!city) throw new TravelError("bad-input", "city is needed (a city name).");
  const day = (v: unknown, what: string) => {
    const d = String(v ?? "").trim();
    if (!DAY.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) throw new TravelError("bad-input", `${what} must be a date, YYYY-MM-DD.`);
    return d;
  };
  const checkin = day(raw.checkin, "checkin");
  const checkout = day(raw.checkout, "checkout");
  if (checkin < new Date(now).toISOString().slice(0, 10)) throw new TravelError("bad-input", "checkin is in the past.");
  const nights = nightsBetween(checkin, checkout);
  if (!(nights >= 1)) throw new TravelError("bad-input", "checkout must be after checkin.");
  if (nights > 60) throw new TravelError("bad-input", "At most 60 nights.");
  const guests = raw.guests === undefined ? 2 : Number(raw.guests);
  if (!Number.isInteger(guests) || guests < 1 || guests > 9) throw new TravelError("bad-input", "guests must be 1-9.");
  const type = raw.type === undefined || raw.type === "" ? "any" : String(raw.type);
  if (type !== "hotel" && type !== "hostel" && type !== "apartment" && type !== "any") throw new TravelError("bad-input", "type must be hotel, hostel, apartment or any.");
  const q: StaySearchQuery = { city, checkin, checkout, nights, guests, type };
  const area = clean(raw.area, 60);
  const near = clean(raw.near, 80);
  if (area) q.area = area;
  if (near) q.near = near;
  if (raw.maxPrice !== undefined && raw.maxPrice !== null && raw.maxPrice !== "") {
    const p = Number(raw.maxPrice);
    if (!(p > 0) || p > 100_000) throw new TravelError("bad-input", "maxPrice must be a number above 0 (USD per night).");
    q.maxPrice = Math.round(p);
  }
  if (raw.currency2) {
    const c = String(raw.currency2).trim().toUpperCase().replace(/^NIS$/, "ILS");
    if (!/^[A-Z]{3}$/.test(c)) throw new TravelError("bad-input", "currency2 must be a 3-letter currency code (ILS, EUR).");
    if (c !== "USD") q.currency2 = c;
  }
  return q;
}

/** Booking's property type filter ids (`nflt=ht_id=…`). */
const BOOKING_TYPE: Record<Exclude<StayType, "any">, number> = { hotel: 204, hostel: 203, apartment: 201 };

/**
 * The public search pages of the sites for a query: Booking.com (every type; ordered by price, or by distance from the
 * named place) and Hostelworld (hostels and dorms: asked for with type hostel or any).
 *
 * @param q - The query.
 * @returns One link per site that offers that kind of stay.
 */
export function stayLinks(q: StaySearchQuery): StayLink[] {
  const where = [q.near, q.area, q.city].filter(Boolean).join(", ");
  const b = new URLSearchParams({ ss: where, checkin: q.checkin, checkout: q.checkout, group_adults: String(q.guests), no_rooms: "1", group_children: "0", selected_currency: "USD", order: q.near ? "distance_from_search" : "price" });
  const nflt: string[] = [];
  if (q.type !== "any") nflt.push(`ht_id=${BOOKING_TYPE[q.type]}`);
  if (q.maxPrice) nflt.push(`price=USD-min-${q.maxPrice}-1`);
  if (nflt.length) b.set("nflt", nflt.join(";"));
  const links: StayLink[] = [{ site: "booking", url: `https://www.booking.com/searchresults.html?${b}` }];
  if (q.type === "hostel" || q.type === "any") {
    const h = new URLSearchParams({ q: [q.area, q.city].filter(Boolean).join(", "), type: "city", from: q.checkin, to: q.checkout, guests: String(q.guests), currency: "USD" });
    links.push({ site: "hostelworld", url: `https://www.hostelworld.com/s?${h}` });
  }
  return [...links, ...moreStayLinks(q)];
}

/**
 * The search pages of the sites KesherAI only links to (not read: their pages are built by script and change often):
 * Airbnb (apartments and any), Agoda (hotels, apartments, any) and Hotels.com (hotels and any). Each carries the place,
 * the dates and the guests, in dollars, cheapest first where the site takes an order, with the price limit where it
 * takes one. Opened in the private browser like the others.
 *
 * @param q - The query.
 * @returns The links for the query's type of stay.
 */
export function moreStayLinks(q: StaySearchQuery): StayLink[] {
  const where = [q.area, q.city].filter(Boolean).join(", ");
  const out: StayLink[] = [];
  if (q.type === "apartment" || q.type === "any") {
    const a = new URLSearchParams({ checkin: q.checkin, checkout: q.checkout, adults: String(q.guests), currency: "USD" });
    if (q.maxPrice) a.set("price_max", String(q.maxPrice));
    if (q.type === "apartment") a.append("room_types[]", "Entire home/apt");
    out.push({ site: "airbnb", url: `https://www.airbnb.com/s/${encodeURIComponent(where)}/homes?${a}` });
  }
  if (q.type !== "hostel") {
    const g = new URLSearchParams({ textToSearch: where, checkIn: q.checkin, checkOut: q.checkout, los: String(q.nights), adults: String(q.guests), rooms: "1", currencyCode: "USD", sort: "priceLowToHigh" });
    out.push({ site: "agoda", url: `https://www.agoda.com/search?${g}` });
  }
  if (q.type === "hotel" || q.type === "any") {
    const h = new URLSearchParams({ destination: where, startDate: q.checkin, endDate: q.checkout, adults: String(q.guests), rooms: "1", sort: "PRICE_LOW_TO_HIGH" });
    out.push({ site: "hotels", url: `https://www.hotels.com/Hotel-Search?${h}` });
  }
  return out;
}

/** Whether KesherAI reads this site's results page (Booking, Hostelworld) or only links to it. */
export const isReadSite = (site: StayLinkSite): site is StaySite => site === "booking" || site === "hostelworld";

/** What an item link of each site looks like (a stay's own page, not a list or a help page). */
const ITEM: Record<StaySite, RegExp> = {
  booking: /^\/hotel\/[a-z]{2}\/[^/?#]+\.html$/i,
  hostelworld: /\/(?:pwa\/)?hosteldetails\.php\/|\/hostels?\/[^/?#]+\/[^/?#]+\/\d+|\/hostels?\/p\/\d+/i,
};

/** @returns A stay's page address on its site, or undefined when it is on another site or not a stay page. Booking keeps the dates and guests. */
export function stayUrl(site: StaySite, href: string, q: StaySearchQuery): string | undefined {
  const ok = onSite(href, SITES[site]);
  if (!ok) return undefined;
  const u = new URL(ok);
  if (!ITEM[site].test(u.pathname)) return undefined;
  u.hash = "";
  u.search = "";
  if (site === "booking") {
    u.searchParams.set("checkin", q.checkin);
    u.searchParams.set("checkout", q.checkout);
    u.searchParams.set("group_adults", String(q.guests));
    u.searchParams.set("selected_currency", "USD");
  } else {
    u.searchParams.set("from", q.checkin);
    u.searchParams.set("to", q.checkout);
    u.searchParams.set("guests", String(q.guests));
  }
  return u.href;
}

const KIND_WORDS: Array<[RegExp, StayCard["kind"]]> = [
  [/hostel|הוסטל|backpacker|dorm|מעונות/i, "hostel"],
  [/apartment|apart|flat|studio|loft|דירה|סטודיו|villa|house/i, "apartment"],
];

/**
 * Takes the stays off one results page: each stay is a link to its own page (with the name), and its price, rating,
 * distance and cancellation come from the lines under that name. A stay with no price is kept (price unknown). The
 * first price of a stay's block after the name is the one used when the page shows a struck-through old price first
 * (the last one is the current).
 *
 * @param site - Which site's page it is.
 * @param read - The page.
 * @param q - The query (dates for the nights, the links' dates).
 * @returns The cards in page order (at most 25), with USD prices; amounts in another currency come back with `rawCurrency` so the caller can convert.
 */
export function extractStays(site: StaySite, read: PageRead, q: StaySearchQuery): Array<StayCard & { rawCurrency?: string; rawAmount?: number }> {
  const seen = new Set<string>();
  const items: Array<{ name: string; url: string }> = [];
  for (const l of pageLinks(read)) {
    const url = stayUrl(site, l.href, q);
    const name = l.label.replace(/\s+/g, " ").trim();
    if (!url || seen.has(url.split("?")[0]!) || name.length < 3 || /^(see|view|show|availability|הצג|בדוק)/i.test(name)) continue;
    seen.add(url.split("?")[0]!);
    items.push({ name, url });
  }
  const lines = pageLines(read.text);
  const blocks = blocksFor(lines, items.map((i) => i.name));
  const out: Array<StayCard & { rawCurrency?: string; rawAmount?: number }> = [];
  for (const b of blocks.slice(0, 25)) {
    const item = items.find((i) => i.name === b.name)!;
    const text = b.block.join("\n");
    const price = currentPrice(b.block);
    const nights = q.nights;
    const per = site === "hostelworld" || /per night|ללילה|\/night/i.test(text);
    let rating: number | undefined;
    let reviews: number | undefined;
    let dist: { m: number; text: string } | undefined;
    let cancel: boolean | undefined;
    for (const l of b.block) {
      rating ??= ratingIn(l);
      reviews ??= reviewsIn(l);
      const d = distanceIn(l);
      if (!dist && d !== undefined) dist = { m: d, text: l.slice(0, 80) };
      cancel ??= freeCancelIn(l);
    }
    const kind = site === "hostelworld" ? "hostel" : (KIND_WORDS.find(([re]) => re.test(item.name))?.[1] ?? (/dorm|shared room|bed in/i.test(text) ? "hostel" : "hotel"));
    const room = /dorm|bed in|מעונות|shared room/i.test(`${item.name}\n${text}`) ? "dorm" : /private|פרטי/i.test(text) ? "private" : "unknown";
    const card: StayCard & { rawCurrency?: string; rawAmount?: number } = { id: shortId(item.url), site, name: item.name.slice(0, 120), kind, room, url: item.url };
    if (price) {
      card.rawCurrency = price.currency;
      card.rawAmount = price.amount;
      const usd = price.currency === "USD" ? price.amount : undefined;
      if (usd !== undefined) Object.assign(card, priceFields(usd, per, nights));
    }
    if (rating !== undefined) card.rating = rating;
    if (reviews !== undefined) card.reviews = reviews;
    if (dist) Object.assign(card, { distanceM: dist.m, distanceText: dist.text });
    if (cancel !== undefined) card.freeCancel = cancel;
    out.push(card);
  }
  return out;
}

/**
 * The price a block shows now: the first price line, and when the lines right after it are prices too (an old price
 * crossed out first, the current one next) the last of them; of two amounts on one line the last.
 */
export function currentPrice(block: readonly string[]): Money | undefined {
  const first = block.findIndex((l) => moneyIn(l).length > 0);
  if (first < 0) return undefined;
  let j = first;
  const pure = (l: string | undefined) => l !== undefined && l.replace(PRICE_TEXT, "").replace(/[\s~\-–]|from/gi, "").length === 0 && moneyIn(l).length > 0;
  while (pure(block[j + 1])) j++;
  return moneyIn(block[j]!).at(-1);
}

/** @returns `perNight` and `total` from one price: Hostelworld shows a night, Booking the whole stay. */
function priceFields(usd: number, perNight: boolean, nights: number): { perNight: number; total: number } {
  return perNight ? { perNight: Math.round(usd * 100) / 100, total: Math.round(usd * nights * 100) / 100 } : { perNight: Math.round((usd / nights) * 100) / 100, total: Math.round(usd * 100) / 100 };
}

/**
 * Orders the stays for the user's need and marks the picks. Stays over `maxPrice` per night are dropped (a stay with no
 * price stays, last). With a named place the order is by distance (then price), else by price (then distance, then rating).
 *
 * @param cards - The cards of all pages.
 * @param q - The query.
 * @returns The ordered cards and the indexes of the nearest, the cheapest and the best balance of price and distance.
 */
export function rankStays(cards: readonly StayCard[], q: Pick<StaySearchQuery, "maxPrice" | "near" | "type">): { stays: StayCard[]; picks: StaysResult["picks"] } {
  const fits = (c: StayCard) => (q.maxPrice === undefined || c.perNight === undefined || c.perNight <= q.maxPrice) && (q.type !== "hotel" || c.kind !== "hostel") && (q.type !== "hostel" || c.kind === "hostel") && (q.type !== "apartment" || c.kind === "apartment");
  const list = cards.filter(fits);
  const by = (a: number | undefined, b: number | undefined) => (a ?? Infinity) - (b ?? Infinity);
  const sorted = [...list].sort((a, b) => (q.near ? by(a.distanceM, b.distanceM) || by(a.perNight, b.perNight) : by(a.perNight, b.perNight) || by(a.distanceM, b.distanceM)) || (b.rating ?? 0) - (a.rating ?? 0));
  const picks: StaysResult["picks"] = {};
  const priced = sorted.map((c, i) => ({ c, i })).filter((x) => x.c.perNight !== undefined);
  const withDist = priced.filter((x) => x.c.distanceM !== undefined);
  if (withDist.length) picks.near = withDist.reduce((a, b) => (b.c.distanceM! < a.c.distanceM! ? b : a)).i;
  if (priced.length) picks.cheap = priced.reduce((a, b) => (b.c.perNight! < a.c.perNight! ? b : a)).i;
  if (withDist.length >= 3) {
    // The balance: the smallest sum of price and distance, each as a share of its largest value.
    const maxP = Math.max(...withDist.map((x) => x.c.perNight!));
    const maxD = Math.max(...withDist.map((x) => x.c.distanceM!));
    const score = (x: (typeof withDist)[number]) => x.c.perNight! / maxP + x.c.distanceM! / maxD;
    const mid = withDist.filter((x) => x.i !== picks.near && x.i !== picks.cheap);
    if (mid.length) picks.balanced = mid.reduce((a, b) => (score(b) < score(a) ? b : a)).i;
  }
  return { stays: sorted, picks };
}

/** What the service needs from outside. */
export interface StayDeps {
  /** The private browser; undefined when this computer has none (the phone alone). */
  reader?: () => PrivateReader | undefined;
  rates: EcbRates;
  /** The clock, ms (tests). */
  now?: () => number;
  /** Tells the browser's activity log what was read (host only, never the address' query). */
  log?: (host: string, ok: boolean, note: string) => void;
}

/** Searches stays: the links, and the first results page of each site when the private browser can read it. */
export class StaySearchService {
  private readonly cache: ReadCache<Array<StayCard & { rawCurrency?: string; rawAmount?: number }>>;

  /** @param d - The reader, the rates and the clock. */
  constructor(private readonly d: StayDeps) {
    this.cache = new ReadCache(d.now);
  }

  /**
   * Runs one stay search: builds the links, reads each site's page once (when it can), converts, ranks.
   *
   * @param q - The checked query.
   * @param signal - Abort (the chat's Stop).
   * @returns The result for the surface and the model.
   */
  async search(q: StaySearchQuery, signal?: AbortSignal): Promise<StaysResult> {
    const links = stayLinks(q);
    const now = this.d.now ?? Date.now;
    const reader = this.d.reader?.();
    const found: StayCard[] = [];
    let read = false;
    let note = reader ? "" : "no-browser";
    let usdPerSecond: { currency: string; rate: number; date: string; stale: boolean } | null | undefined;
    if (q.currency2) {
      const r = await this.d.rates.usdTo(q.currency2).catch(() => undefined);
      usdPerSecond = r ? { currency: q.currency2, ...r } : null;
    }
    if (reader) {
      for (const l of links) {
        if (signal?.aborted) break;
        if (!isReadSite(l.site)) continue;
        let cards = this.cache.get(l.url);
        if (!cards) {
          const host = new URL(l.url).hostname;
          try {
            const page = await reader(l.url, signal);
            cards = page ? extractStays(l.site, page, q) : [];
            if (!page) note ||= "blocked";
            this.d.log?.(host, !!page, cards.length ? `${cards.length} stays` : "no results read");
            if (page) this.cache.set(l.url, cards);
          } catch (e) {
            note = signal?.aborted ? "stopped" : "error";
            this.d.log?.(host, false, (e as Error).message.slice(0, 80));
            continue;
          }
        }
        if (cards.length) read = true;
        for (const c of cards) found.push(await this.toUsd(c));
      }
      if (!read && !note) note = "empty";
    }
    const { stays, picks } = rankStays(found, q);
    return { query: q, links, stays: stays.slice(0, 20), picks, read, readNote: read ? "" : note, ...(usdPerSecond !== undefined ? { second: usdPerSecond } : {}), fetchedAt: now() };
  }

  /** Converts a card whose page showed another currency to USD (the card keeps no price when there is no rate). */
  private async toUsd(c: StayCard & { rawCurrency?: string; rawAmount?: number }): Promise<StayCard> {
    const { rawCurrency, rawAmount, ...card } = c;
    if (card.perNight === undefined && rawCurrency && rawAmount !== undefined && rawCurrency !== "USD") {
      const r = await this.d.rates.usdTo(rawCurrency).catch(() => undefined);
      if (r && r.rate > 0) {
        const per = card.site === "hostelworld";
        return { ...card, ...priceFields(rawAmount / r.rate, per, nightsOf(card.url)) };
      }
    }
    return card;
  }
}

/** @returns The nights of a stay page address (its checkin and checkout, or `from` and `to`), else 1. */
function nightsOf(url: string): number {
  const p = new URL(url).searchParams;
  const n = nightsBetween(p.get("checkin") ?? p.get("from") ?? "", p.get("checkout") ?? p.get("to") ?? "");
  return n >= 1 ? n : 1;
}
