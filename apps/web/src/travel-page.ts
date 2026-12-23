/**
 * The Travel page (`#/travel`): the pure parts. Each tab's form is turned into the body of
 * `POST /api/travel/search/<tab>` (the same input the chat's travel tools take; the server cleans it again), with
 * what is wrong named by a code the page shows in the user's language. No React, no network, so it is tested alone.
 */

/** The tabs of the page (`map`: the personal place map, PlaceMap.tsx). */
export type TravelTab = "places" | "flights" | "full" | "stays" | "tours" | "link" | "saved" | "map";
export const TRAVEL_TABS: readonly TravelTab[] = ["flights", "stays", "tours", "link", "saved", "map", "full", "places"];

/** What can be wrong with a form (shown by the page in Hebrew or English). */
export type TravelFormError = "from-to" | "same-airport" | "date-needed" | "month-needed" | "date-order" | "date-past" | "city-needed" | "url-invalid" | "hubs-many" | "kids-ages";

/** A form turned into a request body, or the first thing wrong with it. */
export type Built<T> = { ok: true; body: T } | { ok: false; error: TravelFormError };

const fail = (error: TravelFormError): { ok: false; error: TravelFormError } => ({ ok: false, error });
const IATA = /^[A-Z]{3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** @returns A trimmed upper-case airport code, or "" when it is not three letters. */
export function airportCode(v: string): string {
  const c = v.trim().toUpperCase();
  return IATA.test(c) ? c : "";
}

/** @returns Today as YYYY-MM-DD in the device's time zone (for "not in the past"). */
export function today(now: number = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The flights form. */
export interface FlightsForm {
  from: string;
  to: string;
  /** YYYY-MM-DD, or YYYY-MM when `flexible`. */
  depart: string;
  /** The return day (or month when flexible); "" for one way. */
  back: string;
  /** Flexible: the whole month, the cheapest days on a calendar, instead of one set date. */
  flexible: boolean;
  /** "Anywhere": no destination; the cheapest cities (of the `depart` month when flexible). */
  anywhere?: boolean;
  adults: number;
  /** Children's ages, as typed ("8, 1"; under 2 = lap infant); "" or unset for none. Set days only. */
  kids?: string;
  /** Self-transfer hubs for the calendar ("ATH, IST"): flexible, or set days with `split`. */
  hubs: string;
  /** Set days: also look for cheaper split tickets via a hub (the hubs above, or {@link DEFAULT_HUBS}). */
  split?: boolean;
  /** Set days, return trip: flexible by ± this many days (0 or unset: exactly; 1-7), so cheaper nearby pairs show. */
  flex?: number;
  /** Set days: nearby airports too at both ends (LHR -> any London airport); the server knows the cities. */
  nearby?: boolean;
  /** Sources to ask for the set-day search (providers, travelpayouts, google, skyscanner, kayak); empty = all. */
  sources?: string[];
}

/** Body of `/api/travel/search/flights` (the chat's `travel_search_flights`). */
export interface FlightsExactBody { from: string; to: string; depart: string; return?: string; adults: number; child_ages?: number[]; sources?: string[]; spread_days?: number; nearby?: boolean }

/** Hubs tried for split tickets when the user names none (common cheap self-transfer cities from Israel). */
export const DEFAULT_HUBS: readonly string[] = ["ATH", "LCA", "IST"];
/** Body of `/api/travel/search/flight-prices` (the chat's `flight_prices`). */
export interface FlightsMonthBody { from: string; to?: string; month?: string; return_month?: string; currency2: "ILS"; hubs?: string[] }

/**
 * What a flights form asks the server: always the month calendar (when the Travelpayouts key is set, the page decides),
 * and the set-date search too when the dates are exact.
 *
 * @param f - The form; `origin` - the home airport used when "from" is empty.
 * @param now - The time, ms (tests).
 * @returns The two bodies, or what is wrong.
 */
export function buildFlights(f: FlightsForm, origin: string, now: number = Date.now()): Built<{ month: FlightsMonthBody; exact?: FlightsExactBody }> {
  const from = airportCode(f.from || origin);
  const to = airportCode(f.to);
  if (f.anywhere) {
    if (!from) return fail("from-to");
    const month = f.depart.slice(0, 7);
    if (month && !MONTH.test(month)) return fail("month-needed");
    if (month && month < today(now).slice(0, 7)) return fail("date-past");
    return { ok: true, body: { month: { from, ...(month ? { month } : {}), currency2: "ILS" } } };
  }
  if (!from || !to) return fail("from-to");
  if (from === to) return fail("same-airport");
  const hubs = f.hubs.split(/[\s,;]+/).filter(Boolean).map(airportCode);
  if (hubs.some((h) => !h)) return fail("from-to");
  const uniq = [...new Set(hubs)].filter((h) => h !== from && h !== to);
  if (uniq.length > 3) return fail("hubs-many");
  const day = today(now);
  const month: FlightsMonthBody = { from, to, month: "", currency2: "ILS" };
  if (uniq.length && f.flexible) month.hubs = uniq;
  if (!f.flexible && f.split) month.hubs = (uniq.length ? uniq : DEFAULT_HUBS.filter((h) => h !== from && h !== to)).slice(0, 3);
  if (f.flexible) {
    if (!MONTH.test(f.depart)) return fail("month-needed");
    if (f.depart < day.slice(0, 7)) return fail("date-past");
    if (f.back && (!MONTH.test(f.back) || f.back < f.depart)) return fail("date-order");
    month.month = f.depart;
    if (f.back) month.return_month = f.back;
    return { ok: true, body: { month } };
  }
  if (!DAY.test(f.depart)) return fail("date-needed");
  if (f.depart < day) return fail("date-past");
  if (f.back && (!DAY.test(f.back) || f.back < f.depart)) return fail("date-order");
  month.month = f.depart.slice(0, 7);
  if (f.back) month.return_month = f.back.slice(0, 7);
  const exact: FlightsExactBody = { from, to, depart: f.depart, adults: Math.min(9, Math.max(1, Math.round(f.adults) || 1)) };
  const kids = parseKidAges(f.kids ?? "", exact.adults);
  if (!kids) return fail("kids-ages");
  if (kids.length) exact.child_ages = kids;
  if (f.back) exact.return = f.back;
  if (f.sources?.length) exact.sources = f.sources;
  if (f.nearby) exact.nearby = true;
  const flex = Math.round(f.flex ?? 0);
  if (f.back && flex >= 1 && flex <= 7) exact.spread_days = flex;
  return { ok: true, body: { month, exact } };
}

/**
 * Reads the children's ages field: numbers 0-17 split by commas or spaces, at most 9 travellers in all and one lap
 * infant (under 2) per adult (the same rule as the server's `cleanChildAges`).
 *
 * @param text - What was typed ("8, 1"); empty = no children.
 * @param adults - The adults in the form.
 * @returns The ages, `[]` for none, or `undefined` when the field is wrong.
 */
export function parseKidAges(text: string, adults: number): number[] | undefined {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const ages = parts.map(Number);
  if (ages.some((a) => !Number.isInteger(a) || a < 0 || a > 17)) return undefined;
  if (adults + ages.length > 9 || ages.filter((a) => a < 2).length > adults) return undefined;
  return ages;
}

/**
 * The body of a price watch for the flights form (set dates only: a watch looks at one trip).
 *
 * @param exact - The set-date body of {@link buildFlights}.
 * @param maxIls - "Tell me at or under" in shekels (0 or empty: only a drop).
 */
export function watchBody(exact: FlightsExactBody, maxIls: number): Record<string, unknown> {
  return { kind: "flight", ...exact, ...(maxIls > 0 ? { max_price_ils: Math.round(maxIls) } : {}) };
}

/** The sources of the set-day flights search, in the order the chips show them. */
export const FLIGHT_SOURCES: readonly string[] = ["providers", "travelpayouts", "google", "skyscanner", "kayak"];

/** The stays form. */
export interface StaysForm { city: string; area: string; near: string; checkin: string; checkout: string; guests: number; type: "any" | "hotel" | "hostel" | "apartment"; maxPrice: string }
/** Body of `/api/travel/search/stays`. */
export interface StaysBody { city: string; area?: string; near?: string; checkin: string; checkout: string; guests: number; type: string; maxPrice?: number; currency2: "ILS" }

/** @returns The stays body, or what is wrong. */
export function buildStays(f: StaysForm, now: number = Date.now()): Built<StaysBody> {
  const city = f.city.trim();
  if (!city) return fail("city-needed");
  if (!DAY.test(f.checkin) || !DAY.test(f.checkout)) return fail("date-needed");
  if (f.checkin < today(now)) return fail("date-past");
  if (f.checkout <= f.checkin) return fail("date-order");
  const body: StaysBody = { city, checkin: f.checkin, checkout: f.checkout, guests: Math.min(9, Math.max(1, Math.round(f.guests) || 2)), type: f.type, currency2: "ILS" };
  if (f.area.trim()) body.area = f.area.trim();
  if (f.near.trim()) body.near = f.near.trim();
  const max = Number(f.maxPrice);
  if (Number.isFinite(max) && max > 0) body.maxPrice = max;
  return { ok: true, body };
}

/** The tours form. */
export interface ToursForm { city: string; date: string; interests: string; maxPrice: string }
/** Body of `/api/travel/search/tours`. */
export interface ToursBody { city: string; date?: string; interests: string[]; maxPrice?: number; currency2: "ILS" }

/** @returns The tours body (the date is optional), or what is wrong. */
export function buildTours(f: ToursForm, now: number = Date.now()): Built<ToursBody> {
  const city = f.city.trim();
  if (!city) return fail("city-needed");
  if (f.date && (!DAY.test(f.date) || f.date < today(now))) return fail(DAY.test(f.date) ? "date-past" : "date-needed");
  const body: ToursBody = { city, interests: f.interests.split(/[,;،]+/).map((x) => x.trim()).filter(Boolean).slice(0, 8), currency2: "ILS" };
  if (f.date) body.date = f.date;
  const max = Number(f.maxPrice);
  if (Number.isFinite(max) && max > 0) body.maxPrice = max;
  return { ok: true, body };
}

/** @returns `{ url }` for an http(s) link, or "url-invalid" (the server reads only http(s), without login). */
export function buildLink(raw: string): Built<{ url: string }> {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? { ok: true, body: { url: u.href } } : fail("url-invalid");
  } catch {
    return fail("url-invalid");
  }
}

/** The most of a result that goes to a chat: a long table must not fill the chat's first message. */
export const CHAT_CONTEXT_MAX = 6000;

/**
 * The first message of a chat opened from a result ("send to a chat"): what was searched and the result as the page
 * got it, then a line asking the model to help from there.
 *
 * @param tab - Which search it was.
 * @param output - The result text (what the chat's model would have read).
 * @param he - The message is in Hebrew.
 */
export function chatContext(tab: TravelTab, output: string, he: boolean): string {
  const what = he
    ? { flights: "חיפוש טיסות", full: "השוואה מלאה", places: "מקומות ששמרתי", stays: "חיפוש לינה", tours: "חיפוש סיורים", link: "טיול מקישור", saved: "האפשרויות השמורות", map: "המפה האישית שלי" }[tab]
    : { flights: "a flights search", full: "a full comparison", places: "saved places", stays: "a stays search", tours: "a tours search", link: "a trip from a link", saved: "the saved options", map: "my personal map" }[tab];
  const text = output.length > CHAT_CONTEXT_MAX ? `${output.slice(0, CHAT_CONTEXT_MAX)}…` : output;
  const ask = he ? "עזור לי לבחור ולתכנן מכאן. אתה רק מחפש: בלי הזמנה ובלי תשלום." : "Help me choose and plan from here. You only search: no booking and no payment.";
  return he ? `זו תוצאה של ${what} מדף הטיולים:\n\n${text}\n\n${ask}` : `This is the result of ${what} from the Travel page:\n\n${text}\n\n${ask}`;
}

/**
 * The item a surface panel (FlightsPanel, StaysPanel, ToursPanel) shows: the page reuses the chat's panels.
 *
 * @param surface - The chat surface id; `kind` - its data kind; `data` - what the server sent as `surface.data`.
 */
export function panelItem(surface: string, kind: string, data: unknown): { surface: string; kind: string; id: string; data: string } {
  return { surface, kind, id: "travel-page", data: JSON.stringify(data) };
}
