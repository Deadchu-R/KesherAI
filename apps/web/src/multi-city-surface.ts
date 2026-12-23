/**
 * Multi-city trips (2-5 flights): the form's legs turned into the request of the chat's `travel_search_flights`, and the
 * check of its `flight-multi` answer (packages/core/src/travel/multi-city.ts). Pure, so it is tested alone.
 */

/** The surface data kind of a multi-city answer. */
export const MULTI_DATA_KIND = "flight-multi";

/** The most and fewest legs (the server's rule). */
export const MIN_LEGS = 2;
export const MAX_LEGS = 5;

/** One leg as typed. */
export interface LegForm {
  from: string;
  to: string;
  date: string;
}

export type MultiFormError = "from-to" | "same-airport" | "date-needed" | "date-past" | "date-order";

/** A priced leg. */
export interface MultiLeg extends LegForm {
  price?: number;
  ils?: number;
  airline?: string;
  source?: string;
  url?: string;
  stops?: number;
  error?: string;
}

/** A multi-city answer. */
export interface MultiData {
  multi: true;
  legs: MultiLeg[];
  adults: number;
  total?: number;
  totalIls?: number;
  ticket?: { price: number; currency: string; airline: string };
  warnings: string[];
  links: Array<{ site: string; url: string }>;
  errors: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === "string";

/**
 * The starting legs of the form: there, and back from there.
 *
 * @param from - The origin already typed; `to` - the destination already typed.
 */
export function startLegs(from = "", to = ""): LegForm[] {
  return [{ from, to, date: "" }, { from: to, to: "", date: "" }];
}

/** @returns The legs with one more (starting where the last one ends), up to {@link MAX_LEGS}. */
export function addLeg(legs: readonly LegForm[]): LegForm[] {
  return legs.length >= MAX_LEGS ? [...legs] : [...legs, { from: legs[legs.length - 1]?.to ?? "", to: "", date: "" }];
}

/** @returns The legs without one, keeping at least {@link MIN_LEGS}. */
export function removeLeg(legs: readonly LegForm[], at: number): LegForm[] {
  return legs.length <= MIN_LEGS ? [...legs] : legs.filter((_, i) => i !== at);
}

/**
 * The body of `POST /api/travel/search/flights` for a multi-city trip.
 *
 * @param legs - As typed; the first "from" may be empty (the home airport).
 * @param adults - 1-9.
 * @param origin - The home airport.
 * @param today - "YYYY-MM-DD".
 * @returns The body, or the first thing wrong.
 */
export function buildMulti(legs: readonly LegForm[], adults: number, origin: string, today: string): { ok: true; body: { legs: LegForm[]; adults: number } } | { ok: false; error: MultiFormError } {
  const out: LegForm[] = [];
  let previous = today;
  for (const [i, l] of legs.entries()) {
    const code = (v: string) => (/^[A-Z]{3}$/.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : "");
    const from = code(l.from || (i === 0 ? origin : ""));
    const to = code(l.to);
    if (!from || !to) return { ok: false, error: "from-to" };
    if (from === to) return { ok: false, error: "same-airport" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(l.date)) return { ok: false, error: "date-needed" };
    if (l.date < previous) return { ok: false, error: i === 0 ? "date-past" : "date-order" };
    previous = l.date;
    out.push({ from, to, date: l.date });
  }
  return { ok: true, body: { legs: out, adults: Math.min(9, Math.max(1, Math.round(adults) || 1)) } };
}

/**
 * Checks the answer before it is shown.
 *
 * @param raw - The `surface.data`, or the card's saved JSON.
 * @returns The data, or undefined when it is not a multi-city answer.
 */
export function parseMulti(raw: unknown): MultiData | undefined {
  if (!isObj(raw) || raw.multi !== true || !Array.isArray(raw.legs) || raw.legs.length < MIN_LEGS || raw.legs.length > MAX_LEGS) return undefined;
  if (!raw.legs.every((l) => isObj(l) && str(l.from) && str(l.to) && str(l.date))) return undefined;
  const t = raw.ticket;
  return {
    multi: true,
    legs: raw.legs as MultiLeg[],
    adults: num(raw.adults) ? raw.adults : 1,
    ...(num(raw.total) ? { total: raw.total } : {}),
    ...(num(raw.totalIls) ? { totalIls: raw.totalIls } : {}),
    ...(isObj(t) && num(t.price) && str(t.currency) ? { ticket: { price: t.price, currency: t.currency, airline: String(t.airline ?? "") } } : {}),
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter(str) : [],
    links: Array.isArray(raw.links) ? raw.links.filter((l): l is { site: string; url: string } => isObj(l) && str(l.site) && str(l.url)) : [],
    errors: Array.isArray(raw.errors) ? raw.errors.filter(str) : [],
  };
}
