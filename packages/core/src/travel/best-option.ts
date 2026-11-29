import type { TripWeatherSummary } from "./weather.js";

/**
 * "Best option" for the Travel page: the user ticks several destinations and/or date pairs, the server searches each
 * one with the chat's own flights tool and asks Open-Meteo for its weather, and this module ranks them (pure, tested).
 * Weights: price 50 %, flying time 20 %, connections 10 %, weather 20 %, each scaled 0-1 across the options; a value an
 * option lacks counts as the average, so a missing duration or weather neither helps nor hurts. An option with no
 * price at all goes last.
 */

/** Most options in one comparison (each one is a full flights search). */
export const BEST_MAX_OPTIONS = 6;

/** One trip to compare. */
export interface BestCandidate {
  to: string;
  depart: string;
  return?: string;
  /** The city's name, for the weather when the code is not in the table. */
  city?: string;
}

/** What was found for one candidate. */
export interface BestInput extends BestCandidate {
  /** The cheapest flight's price (a shekel price when known, so options compare on one scale). */
  price?: { amount: number; currency: string; ils?: number };
  /** Its total flying time, minutes. */
  minutes?: number;
  /** Its most connections either way. */
  stops?: number;
  airline?: string;
  weather?: TripWeatherSummary;
}

/** Why an option ranks where it does (the page writes the words, Hebrew or English). */
export type BestReason = "cheapest" | "fastest" | "fewest-stops" | "best-weather" | "rainy" | "no-price" | "weather-unknown";

/** One ranked option. */
export interface BestRanked extends BestInput {
  rank: number;
  /** 0-100, higher is better (0 for an option with no price). */
  score: number;
  reasons: BestReason[];
  /** How much dearer than the cheapest option, on the shared scale (0 for the cheapest). */
  overCheapest?: number;
}

/** What `POST /api/travel/best` answers. */
export interface BestResult {
  options: BestRanked[];
  /** Safe to show: the parts that failed. */
  errors: string[];
  /** The credit the page shows beside the weather. */
  weatherCredit: string;
}

const WEIGHTS = { price: 0.5, minutes: 0.2, stops: 0.1, weather: 0.2 } as const;

/** @returns The value on the shared price scale: shekels when every priced option has them, else the amount. */
function scaleOf(list: readonly BestInput[]): (b: BestInput) => number | undefined {
  const priced = list.filter((b) => b.price);
  const allIls = priced.length > 0 && priced.every((b) => b.price!.ils !== undefined);
  return (b) => (b.price ? (allIls ? b.price.ils! : b.price.amount) : undefined);
}

/** 0 (best) - 1 (worst) for a value between `lo` and `hi`; the average when the value is missing. */
function norm(v: number | undefined, values: readonly number[]): number {
  if (!values.length) return 0.5;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const x = v ?? values.reduce((a, b) => a + b, 0) / values.length;
  return hi > lo ? (x - lo) / (hi - lo) : 0;
}

/**
 * Ranks the options.
 *
 * @param list - What was found for each candidate.
 * @returns Best first, each with its score, its reasons and how much dearer it is than the cheapest.
 */
export function rankBest(list: readonly BestInput[]): BestRanked[] {
  const worth = scaleOf(list);
  const priced = list.filter((b) => worth(b) !== undefined);
  const prices = priced.map((b) => worth(b)!);
  const mins = priced.map((b) => b.minutes).filter((m): m is number => m !== undefined);
  const stops = priced.map((b) => b.stops).filter((s): s is number => s !== undefined);
  // Weather is "higher is better", so it is scaled as 100 - score.
  const wet = priced.map((b) => b.weather).filter((w): w is TripWeatherSummary => !!w).map((w) => 100 - w.score);
  const cheapest = prices.length ? Math.min(...prices) : undefined;
  const fastest = mins.length ? Math.min(...mins) : undefined;
  const fewest = stops.length ? Math.min(...stops) : undefined;
  const sunniest = wet.length ? 100 - Math.min(...wet) : undefined;
  const scored = list.map((b): BestRanked => {
    const p = worth(b);
    if (p === undefined) return { ...b, rank: 0, score: 0, reasons: ["no-price", ...(!b.weather ? (["weather-unknown"] as const) : [])] };
    const bad = WEIGHTS.price * norm(p, prices) + WEIGHTS.minutes * norm(b.minutes, mins) + WEIGHTS.stops * norm(b.stops, stops) + WEIGHTS.weather * norm(b.weather ? 100 - b.weather.score : undefined, wet);
    const reasons: BestReason[] = [];
    if (priced.length > 1 && p === cheapest) reasons.push("cheapest");
    if (mins.length > 1 && b.minutes !== undefined && b.minutes === fastest) reasons.push("fastest");
    if (stops.length > 1 && b.stops !== undefined && b.stops === fewest && new Set(stops).size > 1) reasons.push("fewest-stops");
    if (wet.length > 1 && b.weather && b.weather.score === sunniest) reasons.push("best-weather");
    if (b.weather && b.weather.days > 0 && b.weather.rainyDays / b.weather.days >= 0.4) reasons.push("rainy");
    if (!b.weather) reasons.push("weather-unknown");
    return { ...b, rank: 0, score: Math.round((1 - bad) * 100), reasons, overCheapest: Math.round(p - (cheapest ?? p)) };
  });
  scored.sort((a, b) => (a.price ? 0 : 1) - (b.price ? 0 : 1) || b.score - a.score || (worth(a) ?? 0) - (worth(b) ?? 0));
  return scored.map((s, i) => ({ ...s, rank: i + 1 }));
}

const REASON_TEXT: Record<BestReason, string> = {
  cheapest: "cheapest",
  fastest: "shortest flying time",
  "fewest-stops": "fewest connections",
  "best-weather": "best weather",
  rainy: "rainy days likely",
  "no-price": "no price found",
  "weather-unknown": "weather unknown",
};

/**
 * The ranking as text (for "send to a chat" and the model).
 *
 * @param r - The result.
 */
export function bestText(r: BestResult): string {
  const lines = r.options.map((o) => {
    const price = o.price ? `${o.price.ils !== undefined ? `₪${o.price.ils}` : `${o.price.amount} ${o.price.currency}`}` : "no price";
    const w = o.weather ? `, ${o.weather.tempMax}°C, ${o.weather.rainyDays}/${o.weather.days} rainy days (${o.weather.kind === "forecast" ? "forecast" : "past years' average"})` : "";
    return `${o.rank}. ${o.to} ${o.depart}${o.return ? `→${o.return}` : ""}: ${price}, score ${o.score}${w}${o.reasons.length ? ` · ${o.reasons.map((x) => REASON_TEXT[x]).join(", ")}` : ""}`;
  });
  return [`Best option of ${r.options.length} trips (price 50 %, flying time 20 %, connections 10 %, weather 20 %):`, ...lines, r.weatherCredit, ...(r.errors.length ? [`Not found: ${r.errors.join("; ")}`] : [])].join("\n");
}
