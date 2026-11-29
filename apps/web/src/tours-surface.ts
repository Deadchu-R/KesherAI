/**
 * The tours chat surface (surfaces.ts; design boards TravelTours desktop + phone): the logic of its card and panel, with no
 * React and no network. The data is what the `tour_search` tool puts in its result's `surface` field (`kind: "tours"`,
 * packages/core/src/travel/tours.ts): organized tours read from GetYourGuide and Viator (when the private browser could
 * read them), the places the model listed, and the sites' search links. KesherAI only searches; the user books on the site.
 */
import type { SecondCurrency } from "./flights-surface";
import { safeSiteUrl } from "./stays-surface";
import type { ChatSurface, ResultExtra } from "./surfaces";

/** The sites a tour comes from. */
export type TourSite = "getyourguide" | "viator";

/** One tour (tours.ts `TourCard`); prices in USD per person, rating 0-5. */
export interface TourCardData {
  id: string;
  site: TourSite;
  name: string;
  durationH?: number;
  rating?: number;
  reviews?: number;
  meeting?: string;
  freeCancel?: boolean;
  cancelText?: string;
  price?: number;
  url: string;
}

/** A place worth being in (tours.ts `Place`). */
export interface PlaceData {
  name: string;
  note?: string;
  free?: boolean;
}

/** What the surface shows (tours.ts `ToursResult`). */
export interface ToursData {
  query: { city: string; date?: string; interests: string[]; maxPrice?: number };
  links: Array<{ site: TourSite; url: string }>;
  tours: TourCardData[];
  places: PlaceData[];
  read: boolean;
  readNote: string;
  second?: SecondCurrency | null;
  fetchedAt: number;
}

/** The surface data kind the tool sets. */
export const TOURS_DATA_KIND = "tours";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const site = (s: unknown): s is TourSite => s === "getyourguide" || s === "viator";

/**
 * Checks the tool's surface data before anything shows it.
 *
 * @param raw - The `surface.data` of a `tour_search` result, or the card's saved JSON.
 * @returns The data, or undefined when it is not tours data.
 */
export function parseToursData(raw: unknown): ToursData | undefined {
  if (!isObj(raw) || !isObj(raw.query) || typeof raw.query.city !== "string") return undefined;
  const q = raw.query;
  const tours = Array.isArray(raw.tours) ? raw.tours.filter((t): t is TourCardData => isObj(t) && typeof t.id === "string" && site(t.site) && typeof t.name === "string" && !!safeSiteUrl(t.url, t.site as TourSite)) : [];
  const links = Array.isArray(raw.links) ? raw.links.filter((l): l is { site: TourSite; url: string } => isObj(l) && site(l.site) && !!safeSiteUrl(l.url, l.site as TourSite)) : [];
  const places = Array.isArray(raw.places) ? raw.places.filter((p): p is PlaceData => isObj(p) && typeof p.name === "string" && !!p.name).slice(0, 12) : [];
  const s = raw.second;
  const second = isObj(s) && typeof s.currency === "string" && /^[A-Z]{3}$/.test(s.currency) && num(s.rate) && s.rate > 0 ? { currency: s.currency, rate: s.rate, date: String(s.date ?? ""), stale: s.stale === true } : s === null ? null : undefined;
  return {
    query: { city: q.city as string, ...(typeof q.date === "string" ? { date: q.date } : {}), interests: Array.isArray(q.interests) ? q.interests.filter((i): i is string => typeof i === "string") : [], ...(num(q.maxPrice) ? { maxPrice: q.maxPrice } : {}) },
    links,
    tours,
    places,
    read: raw.read === true,
    readNote: typeof raw.readNote === "string" ? raw.readNote : "",
    ...(second !== undefined ? { second } : {}),
    fetchedAt: num(raw.fetchedAt) ? raw.fetchedAt : 0,
  };
}

/** @returns The tours item a successful `tour_search` step made (data kept as JSON), or undefined. */
export function toursFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "tour_search" || !ok || extra?.surface?.kind !== TOURS_DATA_KIND) return undefined;
  const d = parseToursData(extra.surface.data);
  if (!d) return undefined;
  return { kind: "tours", id: `${d.query.city}-${d.query.date ?? "any"}-${d.fetchedAt}`, title: d.query.city, data: JSON.stringify(d) };
}

/** The filters of the panel. */
export interface TourFilters {
  /** Highest price per person, USD. */
  maxPrice?: number;
  freeCancel: boolean;
  /** Longest tour in hours. */
  maxHours?: number;
}

/** @returns The tours that pass the filters, in the order they came (already cheapest first). */
export function filterTours(tours: readonly TourCardData[], f: TourFilters): TourCardData[] {
  return tours.filter((t) => (f.maxPrice === undefined || (t.price !== undefined && t.price <= f.maxPrice)) && (!f.freeCancel || t.freeCancel === true) && (f.maxHours === undefined || (t.durationH !== undefined && t.durationH <= f.maxHours)));
}

/** @returns A Google Maps search page for a place in a city (opens in the site's own page; nothing is sent from KesherAI). */
export function mapsUrl(place: string, city: string): string {
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query: `${place}, ${city}` })}`;
}

/** @returns Hours as "3 h" / "2.5 h" / "45 min" text parts: the number and whether it is minutes. */
export function durationParts(h: number): { n: number; minutes: boolean } {
  return h < 1 ? { n: Math.round(h * 60), minutes: true } : { n: Math.round(h * 10) / 10, minutes: false };
}

/** The tours surface: a small card in the message and the tours and places panel; the phone sees it all and opens the site's page. */
export const toursSurface: ChatSurface = {
  id: "tours",
  title: { he: "סיורים ומקומות", en: "Tours and places" },
  kinds: ["tours"],
  fromResult: (tool, ok, _output, extra) => toursFromResult(tool, ok, extra),
  card: () => import("./ToursSurface").then((m) => ({ default: m.ToursCard })),
  panel: () => import("./ToursSurface").then((m) => ({ default: m.ToursPanel })),
  panelClass: "flights-panel",
  tools: ["tour_search"],
  phone: "view+ask",
  versions: "none",
};
