/**
 * "Open in the Travel page" from the chat's travel surfaces (WORK_LIST category 7, travel spec: "shows the whole view
 * inside the chat itself … plus 'open in the travel page'"). The flights, stays and tours panels hand their search to
 * the Travel page (`#/travel`), which opens on the same tab with the form already filled, so the person can change one
 * field and search again without a chat turn.
 *
 * The hand-off goes through this browser's sessionStorage (one short-lived entry, read once), not the address: the
 * page's route stays exactly `#/travel`, nothing of the search lands in the history, and it works the same on the
 * computer, on the phone and over remote (each browser keeps its own entry). Pure apart from the storage it is given.
 */
import type { FullForm } from "./travel-full";
import type { FlightsForm, StaysForm, ToursForm } from "./travel-page";

/** What the Travel page opens with: the tab and the fields of its form. */
export type TravelPrefill =
  | { tab: "flights"; flights: Partial<FlightsForm> }
  | { tab: "stays"; stays: Partial<StaysForm> }
  | { tab: "tours"; tours: Partial<ToursForm> }
  | { tab: "full"; full: Partial<FullForm> }
  | { tab: "places"; places: { text?: string } };

/** The storage key of the hand-off. */
export const PREFILL_KEY = "kesher.travel.prefill";
/** The event the open Travel page listens for, so a page already open in the panel takes a new hand-off too. */
export const PREFILL_EVENT = "kesher:travel-prefill";
/** How long a hand-off stays good: long enough for the page to load (even over remote), short enough to never surprise. */
export const PREFILL_TTL_MS = 2 * 60_000;
/** The longest text kept per field (city names, interests); the page's own checks run on search. */
const MAX_TEXT = 120;

/** The page item that opens the Travel page in the chat's side panel (page-surface.ts `parsePageRef("#/travel")`). */
export const TRAVEL_PAGE_ITEM = { surface: "page", kind: "app", id: "#/travel" } as const;

/** The part of storage this file uses (sessionStorage in the app, a map in tests). */
export interface PrefillStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const text = (v: unknown): string | undefined => (typeof v === "string" ? v.trim().slice(0, MAX_TEXT) : undefined);
const day = (v: unknown): string | undefined => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const dayOrMonth = (v: unknown): string | undefined => (typeof v === "string" && /^\d{4}-\d{2}(-\d{2})?$/.test(v) ? v : undefined);
const count = (v: unknown, max: number): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max ? v : undefined);
const price = (v: unknown): string | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? String(Math.round(v)) : undefined);
const STAY_TYPES: ReadonlySet<string> = new Set(["any", "hotel", "hostel", "apartment"]);

/** Drops the keys whose value is undefined, so a partial form never overwrites a default with nothing. */
function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * The Travel page's flights form for one trip of the chat's "best option" ranking: set days (not flexible).
 *
 * @param t - The origin (when the chat named one), the destination and the dates.
 * @returns The hand-off for the flights tab.
 */
export function prefillFromBest(t: { from?: unknown; to: unknown; depart: unknown; back?: unknown }): TravelPrefill {
  const airport = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
  return { tab: "flights", flights: defined({ from: airport(t.from), to: airport(t.to), depart: day(t.depart), back: day(t.back) ?? "", flexible: false }) };
}

/**
 * The Travel page's flights form for a price calendar shown in the chat: the same route, the whole month (flexible).
 *
 * @param d - The flights surface's data: airports, month and the return month when it is a round trip.
 * @returns The hand-off for the flights tab.
 */
export function prefillFromFlights(d: { from: unknown; to: unknown; month: unknown; returnMonth?: unknown }): TravelPrefill {
  const month = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}$/.test(v) ? v : undefined);
  const airport = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
  return { tab: "flights", flights: defined({ from: airport(d.from), to: airport(d.to), depart: month(d.month), back: month(d.returnMonth) ?? "", flexible: true }) };
}

/**
 * The Travel page's stays form for a stays search shown in the chat.
 *
 * @param q - The stays surface's `query` (city, area, near, dates, guests, type, max price per night).
 * @returns The hand-off for the stays tab.
 */
export function prefillFromStays(q: { city: unknown; area?: unknown; near?: unknown; checkin: unknown; checkout: unknown; guests: unknown; type: unknown; maxPrice?: unknown }): TravelPrefill {
  const type = typeof q.type === "string" && STAY_TYPES.has(q.type) ? (q.type as StaysForm["type"]) : undefined;
  return { tab: "stays", stays: defined({ city: text(q.city), area: text(q.area), near: text(q.near), checkin: day(q.checkin), checkout: day(q.checkout), guests: count(q.guests, 9), type, maxPrice: price(q.maxPrice) }) };
}

/**
 * The Travel page's tours form for a tours search shown in the chat.
 *
 * @param q - The tours surface's `query` (city, day, interests, max price).
 * @returns The hand-off for the tours tab.
 */
export function prefillFromTours(q: { city: unknown; date?: unknown; interests?: unknown; maxPrice?: unknown }): TravelPrefill {
  const interests = Array.isArray(q.interests) ? text(q.interests.filter((s): s is string => typeof s === "string").join(", ")) : undefined;
  return { tab: "tours", tours: defined({ city: text(q.city), date: day(q.date), interests, maxPrice: price(q.maxPrice) }) };
}

/**
 * The full compare view's form for a trip shown in a flights or stays panel.
 *
 * @param t - Whatever the panel knows: airports, the days, the city and the adults.
 * @returns The hand-off for the compare tab; anything odd is left out.
 */
export function prefillFull(t: { from?: unknown; to?: unknown; depart?: unknown; back?: unknown; city?: unknown; adults?: unknown }): TravelPrefill {
  const airport = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
  return { tab: "full", full: defined({ from: airport(t.from), to: airport(t.to), depart: day(t.depart), back: day(t.back), city: text(t.city), adults: count(t.adults, 9) }) };
}

/**
 * Checks a hand-off read back from storage field by field (storage is shared with any script on the page's origin, so
 * nothing is trusted as it is): unknown tabs and fields are dropped, texts are cut, numbers and dates must look right.
 *
 * @param raw - The parsed stored value.
 * @returns The safe hand-off, or undefined.
 */
export function cleanPrefill(raw: unknown): TravelPrefill | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const form = (k: string) => (r[k] && typeof r[k] === "object" ? (r[k] as Record<string, unknown>) : {});
  if (r.tab === "flights") {
    const f = form("flights");
    const airport = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
    const back = f.back === "" ? "" : dayOrMonth(f.back);
    return { tab: "flights", flights: defined({ from: airport(f.from), to: airport(f.to), depart: dayOrMonth(f.depart), back, flexible: typeof f.flexible === "boolean" ? f.flexible : undefined }) };
  }
  if (r.tab === "full") return prefillFull(form("full"));
  if (r.tab === "places") {
    // A shared caption is longer than a form field, so it has its own limit.
    const shared = form("places").text;
    return { tab: "places", places: typeof shared === "string" ? { text: shared.slice(0, 4000) } : {} };
  }
  if (r.tab === "stays") {
    const s = form("stays");
    return prefillFromStays({ ...s, city: s.city, checkin: s.checkin, checkout: s.checkout, guests: s.guests, type: s.type, maxPrice: typeof s.maxPrice === "string" ? Number(s.maxPrice) : undefined });
  }
  if (r.tab === "tours") {
    const t = form("tours");
    const interests = typeof t.interests === "string" ? text(t.interests) : undefined;
    return { tab: "tours", tours: defined({ city: text(t.city), date: day(t.date), interests, maxPrice: price(typeof t.maxPrice === "string" ? Number(t.maxPrice) : undefined) }) };
  }
  return undefined;
}

/**
 * Keeps a hand-off for the Travel page to take.
 *
 * @param p - The hand-off.
 * @param store - Where to keep it (sessionStorage).
 * @param now - The time now (tests).
 */
export function savePrefill(p: TravelPrefill, store: PrefillStore, now: number = Date.now()): void {
  try {
    store.setItem(PREFILL_KEY, JSON.stringify({ at: now, p }));
  } catch {
    // Storage full or blocked (private mode): the page simply opens empty.
  }
}

/**
 * Takes the waiting hand-off once: it is removed whatever it holds, and one older than {@link PREFILL_TTL_MS} (or from
 * the future) is ignored.
 *
 * @param store - Where it was kept (sessionStorage).
 * @param now - The time now (tests).
 * @returns The checked hand-off, or undefined.
 */
export function takePrefill(store: PrefillStore, now: number = Date.now()): TravelPrefill | undefined {
  let raw: string | null;
  try {
    raw = store.getItem(PREFILL_KEY);
    store.removeItem(PREFILL_KEY);
  } catch {
    return undefined;
  }
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { at?: unknown; p?: unknown };
    if (typeof v.at !== "number" || v.at > now + 5_000 || now - v.at > PREFILL_TTL_MS) return undefined;
    return cleanPrefill(v.p);
  } catch {
    return undefined;
  }
}

/** Where the Travel page opens: in the chat's side panel when a chat is open, else as the page itself. */
export type TravelOpenTarget = { panel: { surface: "page"; kind: "app"; id: "#/travel"; convId: string } } | { hash: "#/travel" };

/**
 * Where "Open in the Travel page" goes from the current address: inside a chat (`#/c/<id>`) the page opens in the side
 * panel beside it (every page also lives in the chat), anywhere else the app moves to `#/travel`.
 *
 * @param hash - The current address.
 * @returns The panel item, or the address to go to.
 */
export function travelOpenTarget(hash: string): TravelOpenTarget {
  const chat = /^#\/c\/([^/?#]+)/.exec(hash)?.[1];
  return chat ? { panel: { ...TRAVEL_PAGE_ITEM, convId: chat } } : { hash: "#/travel" };
}
