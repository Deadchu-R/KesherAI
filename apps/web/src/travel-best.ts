/**
 * The Travel page's "best option" and "split tickets" (pure: no React, no network, tested alone).
 *
 * Best option: the user ticks several destinations and/or date pairs; {@link bestCandidates} makes the trips (every
 * destination × every date pair, at most {@link BEST_MAX}), the page posts them to `POST /api/travel/best` (core
 * `best-option.ts` ranks them by price, flying time, connections and an Open-Meteo weather score) and draws the
 * answer, checked by {@link parseBest}.
 *
 * Split tickets: from the month search the page already ran (`flight_prices` with hubs), {@link splitDeals} keeps the
 * self-transfer combinations on the chosen days (± the flexible days) that are cheaper than the cheapest normal ticket,
 * with the saving, and marks the long ones (12-72 h in the hub) as a bonus city visit. Each stays marked with its risk.
 */
import type { FlightData, FlightOption } from "./flights-surface";

/** Most trips in one comparison (the server's limit too). */
export const BEST_MAX = 6;

/** A pair of days to compare. */
export interface DatePair {
  depart: string;
  back?: string;
}

/** One trip for `POST /api/travel/best`. */
export interface BestTrip {
  to: string;
  depart: string;
  return?: string;
}

const IATA = /^[A-Z]{3}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** @returns The destination codes in a typed list ("rom, ath; BCN"), upper-case, unique; `bad` when one is not a code. */
export function parseDestinations(text: string): { codes: string[]; bad: boolean } {
  const parts = text.split(/[\s,;]+/).filter(Boolean).map((p) => p.toUpperCase());
  return { codes: [...new Set(parts.filter((p) => IATA.test(p)))], bad: parts.some((p) => !IATA.test(p)) };
}

/**
 * The trips to compare: each ticked destination on each ticked date pair.
 *
 * @param codes - Destination codes.
 * @param pairs - Date pairs (a pair with no `back` is one way).
 * @param from - The origin, left out of the destinations.
 * @returns The trips, or what is wrong: "few" (fewer than 2), "many" (more than {@link BEST_MAX}), "dates" (a bad pair).
 */
export function bestCandidates(codes: readonly string[], pairs: readonly DatePair[], from = ""): { ok: true; trips: BestTrip[] } | { ok: false; error: "few" | "many" | "dates" } {
  if (pairs.some((p) => !DAY.test(p.depart) || (p.back !== undefined && (!DAY.test(p.back) || p.back < p.depart)))) return { ok: false, error: "dates" };
  const trips: BestTrip[] = [];
  for (const to of codes) {
    if (to === from) continue;
    for (const p of pairs) trips.push({ to, depart: p.depart, ...(p.back ? { return: p.back } : {}) });
  }
  if (trips.length < 2) return { ok: false, error: "few" };
  if (trips.length > BEST_MAX) return { ok: false, error: "many" };
  return { ok: true, trips };
}

/** The weather of a trip (core `weather.ts`). */
export interface BestWeather {
  kind: "forecast" | "climate";
  score: number;
  tempMax: number;
  rainyDays: number;
  days: number;
}

/** Why a trip ranks where it does. */
export type BestReason = "cheapest" | "fastest" | "fewest-stops" | "best-weather" | "rainy" | "no-price" | "weather-unknown";
const REASONS: readonly BestReason[] = ["cheapest", "fastest", "fewest-stops", "best-weather", "rainy", "no-price", "weather-unknown"];

/** One ranked trip as the page draws it. */
export interface BestOptionData extends BestTrip {
  rank: number;
  score: number;
  reasons: BestReason[];
  price?: { amount: number; currency: string; ils?: number };
  minutes?: number;
  stops?: number;
  airline?: string;
  weather?: BestWeather;
  overCheapest?: number;
}

/** What `POST /api/travel/best` answers. */
export interface BestData {
  /** The origin the chat searched from (the chat card only; the page knows its own). */
  from?: string;
  options: BestOptionData[];
  errors: string[];
  weatherCredit: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Checks the answer of `POST /api/travel/best` before the page draws it.
 *
 * @param raw - The answer.
 * @returns The data, or undefined when it is not one.
 */
export function parseBest(raw: unknown): BestData | undefined {
  if (!isObj(raw) || !Array.isArray(raw.options)) return undefined;
  const options: BestOptionData[] = [];
  for (const o of raw.options) {
    if (!isObj(o) || typeof o.to !== "string" || typeof o.depart !== "string" || !num(o.rank) || !num(o.score)) continue;
    const p = isObj(o.price) && num(o.price.amount) && typeof o.price.currency === "string" ? { amount: o.price.amount, currency: o.price.currency, ...(num(o.price.ils) ? { ils: o.price.ils } : {}) } : undefined;
    const w: BestWeather | undefined = isObj(o.weather) && (o.weather.kind === "forecast" || o.weather.kind === "climate") && num(o.weather.score) && num(o.weather.tempMax) && num(o.weather.rainyDays) && num(o.weather.days) ? { kind: o.weather.kind as BestWeather["kind"], score: o.weather.score, tempMax: o.weather.tempMax, rainyDays: o.weather.rainyDays, days: o.weather.days } : undefined;
    options.push({
      to: o.to,
      depart: o.depart,
      ...(typeof o.return === "string" ? { return: o.return } : {}),
      rank: o.rank,
      score: Math.max(0, Math.min(100, Math.round(o.score))),
      reasons: Array.isArray(o.reasons) ? o.reasons.filter((r): r is BestReason => REASONS.includes(r as BestReason)) : [],
      ...(p ? { price: p } : {}),
      ...(num(o.minutes) ? { minutes: o.minutes } : {}),
      ...(num(o.stops) ? { stops: o.stops } : {}),
      ...(typeof o.airline === "string" ? { airline: o.airline } : {}),
      ...(w ? { weather: w } : {}),
      ...(num(o.overCheapest) ? { overCheapest: o.overCheapest } : {}),
    });
  }
  return {
    ...(typeof raw.from === "string" && /^[A-Z]{3}$/.test(raw.from) ? { from: raw.from } : {}),
    options: options.sort((a, b) => a.rank - b.rank),
    errors: Array.isArray(raw.errors) ? raw.errors.filter((e): e is string => typeof e === "string") : [],
    weatherCredit: typeof raw.weatherCredit === "string" ? raw.weatherCredit : "Weather data by Open-Meteo.com",
  };
}

/** A split-ticket deal for the chosen days. */
export interface SplitDeal {
  option: FlightOption;
  /** USD saved against the cheapest normal ticket on the same days (undefined when there is no normal ticket to compare). */
  saving?: number;
  /** 12-72 h in the hub: a bonus city visit. */
  stopover: boolean;
}

/** @returns Whole days from `a` to `b` ("YYYY-MM-DD"). */
const days = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** @returns The day the option comes home (its return ticket's day, or the last ticket's day), for a return trip. */
const homeDay = (o: FlightOption): string | undefined => (o.legs.length === 1 ? o.legs[0]!.returnDate : o.legs[o.legs.length - 1]!.date);

/**
 * The split-ticket deals on the chosen days: self-transfer combinations leaving within ± `flex` days of `depart` (and,
 * for a return trip, back within ± `flex` of `back`) that cost less than the cheapest normal ticket in the same window.
 *
 * @param d - The month search's data (with the hubs' options).
 * @param depart - The chosen departure day.
 * @param back - The chosen return day (undefined: one way).
 * @param flex - ± days (0-7).
 * @param max - How many deals to keep (default 4).
 * @returns The cheapest normal ticket's total (USD) and the deals, cheapest first.
 */
export function splitDeals(d: FlightData, depart: string, back: string | undefined, flex = 0, max = 4): { regular?: number; deals: SplitDeal[] } {
  const f = Math.max(0, Math.min(7, Math.round(flex)));
  const inWindow = (o: FlightOption) => {
    if (!o.legs.length || Math.abs(days(depart, o.legs[0]!.date)) > f) return false;
    if (!back) return true;
    const h = homeDay(o);
    return !!h && Math.abs(days(back, h)) <= f;
  };
  const near = d.options.filter(inWindow);
  const regular = near.filter((o) => o.kind !== "self-transfer").reduce<number | undefined>((m, o) => (m === undefined || o.total < m ? o.total : m), undefined);
  const deals = near
    .filter((o) => o.kind === "self-transfer" && (regular === undefined || o.total < regular))
    .sort((a, b) => a.total - b.total)
    .slice(0, max)
    .map((o): SplitDeal => ({ option: o, ...(regular !== undefined ? { saving: Math.round(regular - o.total) } : {}), stopover: (o.gapHours ?? 0) >= 12 && (o.gapHours ?? 0) <= 72 }));
  return { ...(regular !== undefined ? { regular } : {}), deals };
}
