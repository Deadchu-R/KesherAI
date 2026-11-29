/**
 * The stays chat surface (surfaces.ts; design boards TravelStays desktop + phone): the logic of its card and panel, with no
 * React and no network, so it is tested on its own. The data is what the `stay_search` tool puts in its result's `surface`
 * field (`kind: "stays"`, packages/core/src/travel/stays.ts): the cards read from the sites' first results page (when the
 * private browser could read it), the ranking picks and the sites' search links. KesherAI only searches; the user books on
 * the site.
 */
import type { SecondCurrency } from "./flights-surface";
import type { ChatSurface, ResultExtra } from "./surfaces";

/** The sites a stay comes from. */
export type StaySite = "booking" | "hostelworld";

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
  links: Array<{ site: StaySite; url: string }>;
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
const HOSTS: Record<StaySite, string> = { booking: "booking.com", hostelworld: "hostelworld.com" };

/** @returns The address when it is an https page of that site (or a sub-domain of it), else undefined. */
export function safeSiteUrl(url: unknown, site: StaySite | "getyourguide" | "viator"): string | undefined {
  const host = site === "booking" || site === "hostelworld" ? HOSTS[site] : `${site}.com`;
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
  const links = Array.isArray(raw.links) ? raw.links.filter((l): l is { site: StaySite; url: string } => isObj(l) && site(l.site) && !!safeSiteUrl(l.url, l.site as StaySite)) : [];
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

/** The stays surface: a small card in the message and the cards panel; the phone sees it all and opens the site's page. */
export const staysSurface: ChatSurface = {
  id: "stays",
  title: { he: "לינה", en: "Stays" },
  kinds: ["stays"],
  fromResult: (tool, ok, _output, extra) => staysFromResult(tool, ok, extra),
  card: () => import("./StaysSurface").then((m) => ({ default: m.StaysCard })),
  panel: () => import("./StaysSurface").then((m) => ({ default: m.StaysPanel })),
  panelClass: "flights-panel",
  tools: ["stay_search"],
  phone: "view+ask",
  versions: "none",
};
