/**
 * The stays chat surface (surfaces.ts; design boards TravelStays desktop + phone): the logic of its card and panel, with no
 * React and no network, so it is tested on its own. The data is what the `stay_search` tool puts in its result's `surface`
 * field (`kind: "stays"`, packages/core/src/travel/stays.ts): the cards read from the sites' first results page (when the
 * private browser could read it), the ranking picks and the sites' search links. KesherAI only searches; the user books on
 * the site.
 */
import type { SecondCurrency } from "./flights-surface";
import type { ResultExtra } from "./surfaces";

/** The sites a stay comes from. */
export type StaySite = "booking" | "hostelworld";

/** The sites a search links to: the read ones and the link-only ones (stays.ts `StayLinkSite`). */
export type StayLinkSite = StaySite | "airbnb" | "agoda" | "hotels";

/** One stay (stays.ts `StayCard`); prices in USD. */
export interface StayCardData {
  id: string;
  site: StaySite;
  name: string;
  kind: "hotel" | "hostel" | "apartment";
  room: "dorm" | "private" | "unknown";
  perNight?: number;
  total?: number;
  rating?: number;
  reviews?: number;
  distanceM?: number;
  distanceText?: string;
  freeCancel?: boolean;
  url: string;
}

/** What the surface shows (stays.ts `StaysResult`). */
export interface StaysData {
  query: { city: string; area?: string; near?: string; checkin: string; checkout: string; nights: number; guests: number; type: string; maxPrice?: number };
  links: Array<{ site: StayLinkSite; url: string }>;
  stays: StayCardData[];
  picks: { near?: number; cheap?: number; balanced?: number };
  read: boolean;
  readNote: string;
  second?: SecondCurrency | null;
  fetchedAt: number;
}

/** The surface data kind the tool sets. */
export const STAYS_DATA_KIND = "stays";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The hosts each site's pages may be on: an address from anywhere else never opens. */
const HOSTS: Record<StayLinkSite, string> = { booking: "booking.com", hostelworld: "hostelworld.com", airbnb: "airbnb.com", agoda: "agoda.com", hotels: "hotels.com" };

/** @returns The address when it is an https page of that site (or a sub-domain of it), else undefined. */
export function safeSiteUrl(url: unknown, site: StayLinkSite | "getyourguide" | "viator"): string | undefined {
  const host = Object.hasOwn(HOSTS, site) ? HOSTS[site as StayLinkSite] : `${site}.com`;
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && !u.username && !u.password && (u.hostname === host || u.hostname.endsWith(`.${host}`)) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks the tool's surface data before anything shows it (it comes from the server, but a chat's saved events could be
 * old or hand-edited): the query, and only cards and links on the right site with the fields the surface reads.
 *
 * @param raw - The `surface.data` of a `stay_search` result, or the card's saved JSON.
 * @returns The data, or undefined when it is not stays data.
 */
export function parseStaysData(raw: unknown): StaysData | undefined {
  if (!isObj(raw) || !isObj(raw.query)) return undefined;
  const q = raw.query;
  if (typeof q.city !== "string" || typeof q.checkin !== "string" || !DAY.test(q.checkin) || typeof q.checkout !== "string" || !DAY.test(q.checkout) || !num(q.nights) || !num(q.guests)) return undefined;
  const site = (s: unknown): s is StaySite => s === "booking" || s === "hostelworld";
  const stays = Array.isArray(raw.stays)
    ? raw.stays.filter((c): c is StayCardData => isObj(c) && typeof c.id === "string" && site(c.site) && typeof c.name === "string" && !!safeSiteUrl(c.url, c.site as StaySite))
        .map((c) => ({ ...c, kind: c.kind === "hostel" || c.kind === "apartment" ? c.kind : "hotel", room: c.room === "dorm" || c.room === "private" ? c.room : "unknown" }) as StayCardData)
    : [];
  const linkSite = (s: unknown): s is StayLinkSite => site(s) || s === "airbnb" || s === "agoda" || s === "hotels";
  const links = Array.isArray(raw.links) ? raw.links.filter((l): l is { site: StayLinkSite; url: string } => isObj(l) && linkSite(l.site) && !!safeSiteUrl(l.url, l.site as StayLinkSite)) : [];
  const p = isObj(raw.picks) ? raw.picks : {};
  const idx = (v: unknown) => (num(v) && Number.isInteger(v) && v >= 0 && v < stays.length ? v : undefined);
  const s = raw.second;
  const second = isObj(s) && typeof s.currency === "string" && /^[A-Z]{3}$/.test(s.currency) && num(s.rate) && s.rate > 0 ? { currency: s.currency, rate: s.rate, date: String(s.date ?? ""), stale: s.stale === true } : s === null ? null : undefined;
  return {
    query: { city: q.city, ...(typeof q.area === "string" ? { area: q.area } : {}), ...(typeof q.near === "string" ? { near: q.near } : {}), checkin: q.checkin, checkout: q.checkout, nights: q.nights, guests: q.guests, type: typeof q.type === "string" ? q.type : "any", ...(num(q.maxPrice) ? { maxPrice: q.maxPrice } : {}) },
    links,
    stays,
    picks: { ...(idx(p.near) !== undefined ? { near: idx(p.near) } : {}), ...(idx(p.cheap) !== undefined ? { cheap: idx(p.cheap) } : {}), ...(idx(p.balanced) !== undefined ? { balanced: idx(p.balanced) } : {}) },
    read: raw.read === true,
    readNote: typeof raw.readNote === "string" ? raw.readNote : "",
    ...(second !== undefined ? { second } : {}),
    fetchedAt: num(raw.fetchedAt) ? raw.fetchedAt : 0,
  };
}

/**
 * The stays item a tool step made: a successful `stay_search` step with data. The item keeps the data as JSON in `data`.
 *
 * @returns The item, or undefined.
 */
export function staysFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "stay_search" || !ok || extra?.surface?.kind !== STAYS_DATA_KIND) return undefined;
  const d = parseStaysData(extra.surface.data);
  if (!d) return undefined;
  return { kind: "stays", id: `${d.query.city}-${d.query.checkin}-${d.query.checkout}-${d.fetchedAt}`, title: `${d.query.city} ${d.query.checkin} → ${d.query.checkout}`, data: JSON.stringify(d) };
}

/** The filters of the panel. */
export interface StayFilters {
  /** Highest price per night, USD. */
  maxPrice?: number;
  /** Lowest rating 0-10. */
  minRating?: number;
  room: "all" | "private" | "dorm";
  freeCancel: boolean;
  /** Only the stays within `nearM` metres of the named place or centre. */
  nearOnly: boolean;
}

/** What "near" means: within 1.5 km. */
export const NEAR_M = 1500;

/** @returns The stays that pass the filters, in the order they came (already ranked). A stay with no price passes a price filter only when none is set. */
export function filterStays(stays: readonly StayCardData[], f: StayFilters): StayCardData[] {
  return stays.filter((s) => {
    if (f.maxPrice !== undefined && (s.perNight === undefined || s.perNight > f.maxPrice)) return false;
    if (f.minRating !== undefined && (s.rating === undefined || s.rating < f.minRating)) return false;
    if (f.room !== "all" && s.room !== f.room) return false;
    if (f.freeCancel && s.freeCancel !== true) return false;
    if (f.nearOnly && (s.distanceM === undefined || s.distanceM > NEAR_M)) return false;
    return true;
  });
}

/** @returns "350 m" or "1.4 km" for a distance in metres. */
export function distanceLabel(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(Math.round(m / 100) / 10).toString()} km`;
}

/** @returns The cheapest price per night among the stays, or undefined. */
export function lowestNight(stays: readonly StayCardData[]): number | undefined {
  return stays.reduce<number | undefined>((a, s) => (s.perNight !== undefined && (a === undefined || s.perNight < a) ? s.perNight : a), undefined);
}

/** One dot of the price-by-distance map: `x` and `y` are 0..1 inside the plot (x: distance, y: price, cheap at the bottom). */
export interface StayMapPoint {
  id: string;
  x: number;
  y: number;
}

/** What the map draws (stayMap). */
export interface StayMapData {
  points: StayMapPoint[];
  /** The distance at the right edge, metres (a round number). */
  maxM: number;
  /** The price at the top edge, USD per night (a round number). */
  maxUsd: number;
  /** How many stays have no price or no distance, so they are not dots (they stay in the list). */
  skipped: number;
}

/** @returns `v` rounded up to 1, 2, 2.5 or 5 times a power of ten (a tidy axis end). */
function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/**
 * The "map" of the stays: no coordinates come from the sites' list, so it is not a street map but the one thing every card
 * does carry, distance from the named place against price per night. Cheap and near is the bottom-left corner. A stay with no
 * price or no distance is left out (counted in `skipped`), never guessed.
 *
 * @param stays - The stays to draw (the filtered list).
 * @returns The dots and the axis ends.
 */
export function stayMap(stays: readonly StayCardData[]): StayMapData {
  const usable = stays.filter((s) => s.perNight !== undefined && s.perNight >= 0 && s.distanceM !== undefined && s.distanceM >= 0);
  const maxM = niceCeil(Math.max(0, ...usable.map((s) => s.distanceM as number)));
  const maxUsd = niceCeil(Math.max(0, ...usable.map((s) => s.perNight as number)));
  return {
    points: usable.map((s) => ({ id: s.id, x: (s.distanceM as number) / maxM, y: (s.perNight as number) / maxUsd })),
    maxM,
    maxUsd,
    skipped: stays.length - usable.length,
  };
}
