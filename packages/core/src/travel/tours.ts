/**
 * Tours search (chat tool `tour_search`, WORK_LIST travel T3 + T6): organized tours and the places worth being in, a
 * system of its own (not mixed with flights or stays unless the user asks). Same approach as stays.ts: the public search
 * pages of GetYourGuide and Viator are built as links, and when KesherAI's private browser is there each page is read once
 * in a fresh private session (no login, no clicks, no further pages, the same address not again within 10 minutes) to
 * take name, price, rating, duration, meeting point and cancellation off it. Without the browser: links only.
 * Prices are asked in USD; KesherAI never books.
 */
import { EcbRates } from "./flights.js";
import { TravelError } from "./types.js";
import { blocksFor, freeCancelIn, moneyIn, onSite, PRICE_TEXT, pageLines, pageLinks, ReadCache, reviewsIn, shortId, type Money, type PageRead, type PrivateReader } from "./site-read.js";

/** What `tour_search` asks (checked by {@link cleanTourSearch}). */
export interface TourSearchQuery {
  city: string;
  /** "YYYY-MM-DD", when the user knows the day. */
  date?: string;
  /** What the user likes ("food", "history"): added to the search text. */
  interests: string[];
  /** Highest price per person, USD. */
  maxPrice?: number;
  currency2?: string;
}

/** The sites a tour card comes from. */
export type TourSite = "getyourguide" | "viator";

/** The public search page of one site. */
export interface TourLink {
  site: TourSite;
  url: string;
}

/** One tour found on a results page. Prices are USD per person. */
export interface TourCard {
  id: string;
  site: TourSite;
  name: string;
  /** Hours (a 90 minute tour is 1.5). */
  durationH?: number;
  /** Stars, 0-5 (the tour sites' own scale). */
  rating?: number;
  reviews?: number;
  meeting?: string;
  freeCancel?: boolean;
  /** The page's words for the cancellation rule ("Free cancellation up to 24 hours before"). */
  cancelText?: string;
  price?: number;
  url: string;
}

/** A place worth being in, given by the model from what the user sent or it knows: shown in a list with a map link. */
export interface Place {
  name: string;
  note?: string;
  /** Free to enter. */
  free?: boolean;
}

/** What the surface shows (the `surface.data` of kind `tours`). */
export interface ToursResult {
  query: TourSearchQuery;
  links: TourLink[];
  tours: TourCard[];
  places: Place[];
  read: boolean;
  readNote: string;
  second?: { currency: string; rate: number; date: string; stale: boolean } | null;
  fetchedAt: number;
}

const SITES: Record<TourSite, readonly string[]> = { getyourguide: ["getyourguide.com"], viator: ["viator.com"] };

/** @returns The text trimmed, without control characters, cut to `max` (or undefined when empty). */
function clean(v: unknown, max: number): string | undefined {
  const s = String(v ?? "").replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return s || undefined;
}

/**
 * Checks and cleans a `tour_search` input.
 *
 * @param raw - What the model gave (`places`: up to 12 `{name, note?, free?}`).
 * @param now - The time, ms.
 * @returns The query and the places.
 * @throws TravelError "bad-input" with what to fix.
 */
export function cleanTourSearch(raw: Record<string, unknown>, now: number = Date.now()): { query: TourSearchQuery; places: Place[] } {
  const city = clean(raw.city, 80);
  if (!city) throw new TravelError("bad-input", "city is needed (a city name).");
  const query: TourSearchQuery = { city, interests: [] };
  if (raw.date !== undefined && raw.date !== "") {
    const d = String(raw.date).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) throw new TravelError("bad-input", "date must be YYYY-MM-DD.");
    if (d < new Date(now).toISOString().slice(0, 10)) throw new TravelError("bad-input", "date is in the past.");
    query.date = d;
  }
  const interests = Array.isArray(raw.interests) ? raw.interests : typeof raw.interests === "string" ? [raw.interests] : [];
  query.interests = interests.map((i) => clean(i, 40)).filter((i): i is string => !!i).slice(0, 5);
  if (raw.maxPrice !== undefined && raw.maxPrice !== null && raw.maxPrice !== "") {
    const p = Number(raw.maxPrice);
    if (!(p > 0) || p > 100_000) throw new TravelError("bad-input", "maxPrice must be a number above 0 (USD per person).");
    query.maxPrice = Math.round(p);
  }
  if (raw.currency2) {
    const c = String(raw.currency2).trim().toUpperCase().replace(/^NIS$/, "ILS");
    if (!/^[A-Z]{3}$/.test(c)) throw new TravelError("bad-input", "currency2 must be a 3-letter currency code (ILS, EUR).");
    if (c !== "USD") query.currency2 = c;
  }
  const places: Place[] = [];
  if (Array.isArray(raw.places)) {
    for (const p of raw.places.slice(0, 12)) {
      const o: Record<string, unknown> = p && typeof p === "object" ? (p as Record<string, unknown>) : { name: p };
      const name = clean(o.name, 80);
      if (!name) continue;
      const note = clean(o.note, 160);
      places.push({ name, ...(note ? { note } : {}), ...(o.free === true ? { free: true } : {}) });
    }
  }
  return { query, places };
}

/**
 * The public search pages of GetYourGuide and Viator for a query (the interests are part of the search text).
 *
 * @param q - The query.
 * @returns One link per site.
 */
export function tourLinks(q: TourSearchQuery): TourLink[] {
  const text = [...q.interests, q.city].join(" ");
  const g = new URLSearchParams({ q: text, currency: "USD" });
  const v = new URLSearchParams({ text, currency: "USD" });
  if (q.date) {
    g.set("date_from", q.date);
    g.set("date_to", q.date);
    v.set("startDate", q.date);
    v.set("endDate", q.date);
  }
  return [
    { site: "getyourguide", url: `https://www.getyourguide.com/s/?${g}` },
    { site: "viator", url: `https://www.viator.com/searchResults/all?${v}` },
  ];
}

/** What a tour's own page looks like on each site. */
const ITEM: Record<TourSite, RegExp> = {
  getyourguide: /-t\d+\/?$/i,
  viator: /\/tours\/[^/]+\/[^/]+\/d\d+-[A-Za-z0-9]+\/?$/i,
};

/** @returns A tour's page address on its site (without the query), or undefined for any other address. */
export function tourUrl(site: TourSite, href: string): string | undefined {
  const ok = onSite(href, SITES[site]);
  if (!ok) return undefined;
  const u = new URL(ok);
  if (!ITEM[site].test(u.pathname)) return undefined;
  u.search = "";
  u.hash = "";
  return u.href;
}

/** @returns Stars 0-5 from a line like "4.7", "4,7 / 5", "Rated 4.7 out of 5" (a line with more text is not a rating), else undefined. */
export function starsIn(line: string): number | undefined {
  const m = /^(?:(?:Rated|Rating|דירוג)\s*:?\s*)?(\d(?:[.,]\d)?)(?:\s*(?:\/|out of)\s*5)?$/i.exec(line.trim());
  const n = m ? Number(m[1]!.replace(",", ".")) : NaN;
  return n >= 0 && n <= 5 ? n : undefined;
}

/** @returns Hours from "3 hours", "2.5 h", "90 minutes", "3 שעות", "Duration: 1.5 hours", else undefined. */
export function durationIn(line: string): number | undefined {
  const h = /(\d+(?:[.,]\d+)?)\s*(?:hours?|hrs?|h|שעות|שעה)(?![a-z])/i.exec(line);
  if (h) return Number(h[1]!.replace(",", "."));
  const m = /(\d+)\s*(?:minutes?|mins?|דקות|דק')/i.exec(line);
  return m ? Math.round((Number(m[1]) / 60) * 100) / 100 : undefined;
}

/**
 * Takes the tours off one results page: each tour is a link to its own page; the lines under its name give the price
 * ("from $58 per person"; the last of a run of price lines is the current one), rating, reviews, duration, meeting point
 * and cancellation.
 *
 * @param site - Which site's page it is.
 * @param read - The page.
 * @returns The cards in page order (at most 25); amounts in another currency come back with `rawCurrency` / `rawAmount`.
 */
export function extractTours(site: TourSite, read: PageRead): Array<TourCard & { rawCurrency?: string; rawAmount?: number }> {
  const seen = new Set<string>();
  const items: Array<{ name: string; url: string }> = [];
  for (const l of pageLinks(read)) {
    const url = tourUrl(site, l.href);
    const name = l.label.replace(/\s+/g, " ").trim();
    if (!url || seen.has(url) || name.length < 3) continue;
    seen.add(url);
    items.push({ name, url });
  }
  const out: Array<TourCard & { rawCurrency?: string; rawAmount?: number }> = [];
  for (const b of blocksFor(pageLines(read.text), items.map((i) => i.name)).slice(0, 25)) {
    const item = items.find((i) => i.name === b.name)!;
    const card: TourCard & { rawCurrency?: string; rawAmount?: number } = { id: shortId(item.url), site, name: item.name.slice(0, 140), url: item.url };
    const price = currentTourPrice(b.block);
    if (price) {
      card.rawCurrency = price.currency;
      card.rawAmount = price.amount;
      if (price.currency === "USD") card.price = price.amount;
    }
    for (const l of b.block) {
      card.rating ??= starsIn(l);
      card.reviews ??= reviewsIn(l);
      card.durationH ??= /duration|hours?|hrs?|שעות|minutes?|דקות/i.test(l) ? durationIn(l) : undefined;
      const meet = /(?:meeting point|meet at|נקודת מפגש)\s*:?\s*(.{3,100})/i.exec(l);
      if (meet && !card.meeting) card.meeting = meet[1]!.trim();
      const fc = freeCancelIn(l);
      if (fc !== undefined && card.freeCancel === undefined) {
        card.freeCancel = fc;
        card.cancelText = l.slice(0, 90);
      }
    }
    out.push(card);
  }
  return out;
}

/** The price a tour block shows now: the first price line, or the last of the price-only lines right after it. */
function currentTourPrice(block: readonly string[]): Money | undefined {
  const first = block.findIndex((l) => moneyIn(l).length > 0);
  if (first < 0) return undefined;
  let j = first;
  const pure = (l: string | undefined) => l !== undefined && moneyIn(l).length > 0 && l.replace(PRICE_TEXT, "").replace(/[\s~\-–]|from/gi, "").length === 0;
  while (pure(block[j + 1])) j++;
  return moneyIn(block[j]!).at(-1);
}

/**
 * Orders tours: over the price limit dropped; the best rating first among the cheaper half is not guessed: the order is
 * cheapest first (no price last), ties by the better rating.
 *
 * @returns The ordered list.
 */
export function rankTours(cards: readonly TourCard[], q: Pick<TourSearchQuery, "maxPrice">): TourCard[] {
  return cards
    .filter((c) => q.maxPrice === undefined || c.price === undefined || c.price <= q.maxPrice)
    .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity) || (b.rating ?? 0) - (a.rating ?? 0));
}

/** What the service needs from outside. */
export interface TourDeps {
  reader?: () => PrivateReader | undefined;
  rates: EcbRates;
  now?: () => number;
  log?: (host: string, ok: boolean, note: string) => void;
}

/** Searches tours: the links, and the first results page of each site when the private browser can read it. */
export class TourSearchService {
  private readonly cache: ReadCache<Array<TourCard & { rawCurrency?: string; rawAmount?: number }>>;

  /** @param d - The reader, the rates and the clock. */
  constructor(private readonly d: TourDeps) {
    this.cache = new ReadCache(d.now);
  }

  /**
   * Runs one tour search.
   *
   * @param q - The checked query.
   * @param places - The places the model listed (kept as they are).
   * @param signal - Abort (the chat's Stop).
   * @returns The result for the surface and the model.
   */
  async search(q: TourSearchQuery, places: Place[], signal?: AbortSignal): Promise<ToursResult> {
    const links = tourLinks(q);
    const reader = this.d.reader?.();
    const found: TourCard[] = [];
    let read = false;
    let note = reader ? "" : "no-browser";
    let second: ToursResult["second"];
    if (q.currency2) {
      const r = await this.d.rates.usdTo(q.currency2).catch(() => undefined);
      second = r ? { currency: q.currency2, ...r } : null;
    }
    if (reader) {
      for (const l of links) {
        if (signal?.aborted) break;
        let cards = this.cache.get(l.url);
        if (!cards) {
          const host = new URL(l.url).hostname;
          try {
            const page = await reader(l.url, signal);
            cards = page ? extractTours(l.site, page) : [];
            if (!page) note ||= "blocked";
            this.d.log?.(host, !!page, cards.length ? `${cards.length} tours` : "no results read");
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
    return { query: q, links, tours: rankTours(found, q).slice(0, 20), places, read, readNote: read ? "" : note, ...(second !== undefined ? { second } : {}), fetchedAt: (this.d.now ?? Date.now)() };
  }

  /** Converts a card whose page showed another currency to USD (no price when there is no rate). */
  private async toUsd(c: TourCard & { rawCurrency?: string; rawAmount?: number }): Promise<TourCard> {
    const { rawCurrency, rawAmount, ...card } = c;
    if (card.price === undefined && rawCurrency && rawAmount !== undefined) {
      const r = await this.d.rates.usdTo(rawCurrency).catch(() => undefined);
      if (r && r.rate > 0) card.price = Math.round((rawAmount / r.rate) * 100) / 100;
    }
    return card;
  }
}
