/**
 * The Travel page's Saved tab (pure: no React, no network, tested alone): the check of the saved list, the side-by-side comparison of 2-4 saved options with
 * the best value of each row marked (also the chat's `travel-compare` card), the price-history sparkline, and the
 * body of a scheduled price tracking (`POST /api/travel/saved/:id/track`, the schedule grammar of chat-schedule.ts).
 */

/** Most options compared at once. */
export const COMPARE_MAX = 4;

/** One connection of a saved flight. */
export interface SavedLayoverData {
  at: string;
  minutes?: number;
}

/** One direction of a saved flight. */
export interface SavedLegData {
  depart?: string;
  arrive?: string;
  stops: number;
  minutes?: number;
  layovers?: SavedLayoverData[];
}

/** What a saved card holds (core saved.ts `SavedCard`). */
export interface SavedCardData {
  name: string;
  source: string;
  price: number;
  currency: string;
  ils?: number;
  perPerson?: boolean;
  people: number;
  out?: SavedLegData;
  back?: SavedLegData;
  bags?: boolean;
  nights?: number;
  rating?: number;
  /** Tours: how long, hours. */
  hours?: number;
  weather?: number;
  url?: string;
}

/** One look of a tracking (core watches.ts `CheckLog`). */
export interface CheckData {
  at: number;
  ils?: number;
  who?: string;
  error?: string;
  alert?: "drop" | "target";
}

/** A price tracking as the server shows it (routes/travel-saved.ts `TrackingView`). */
export interface TrackingData {
  id: string;
  title: string;
  when: string;
  due: number;
  paused: boolean;
  until?: string;
  maxIls?: number;
  dropPercent?: number;
  lastRun?: number;
  lastResult?: string;
  expired: boolean;
  history: Array<{ at: number; ils: number }>;
  /** The last looks, newest first. */
  checks: CheckData[];
}

/** One saved option. */
export interface SavedData {
  id: string;
  kind: "flight" | "stay" | "tour";
  savedAt: number;
  title: string;
  /** The user's own name for it. */
  label?: string;
  /** The trip's days from its search: "2027-03-10 – 2027-03-17" or one day. */
  dates?: string;
  card: SavedCardData;
  tracking?: TrackingData;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** @returns A checked leg, or undefined. */
function leg(v: unknown): SavedLegData | undefined {
  if (!isObj(v) || !num(v.stops)) return undefined;
  const lays = Array.isArray(v.layovers) ? v.layovers.filter((l): l is Record<string, unknown> => isObj(l) && typeof l.at === "string").map((l) => ({ at: l.at as string, ...(num(l.minutes) ? { minutes: l.minutes } : {}) })) : [];
  return { stops: v.stops, ...(str(v.depart) ? { depart: str(v.depart) } : {}), ...(str(v.arrive) ? { arrive: str(v.arrive) } : {}), ...(num(v.minutes) ? { minutes: v.minutes } : {}), ...(lays.length ? { layovers: lays } : {}) };
}

/** @returns A checked tracking, or undefined. */
function tracking(v: unknown): TrackingData | undefined {
  if (!isObj(v) || typeof v.id !== "string" || typeof v.when !== "string" || !num(v.due)) return undefined;
  return {
    id: v.id, title: str(v.title), when: v.when, due: v.due, paused: v.paused === true, expired: v.expired === true,
    ...(str(v.until) ? { until: str(v.until) } : {}), ...(num(v.maxIls) ? { maxIls: v.maxIls } : {}), ...(num(v.dropPercent) ? { dropPercent: v.dropPercent } : {}),
    ...(num(v.lastRun) ? { lastRun: v.lastRun } : {}), ...(str(v.lastResult) ? { lastResult: str(v.lastResult) } : {}),
    history: Array.isArray(v.history) ? v.history.filter((p): p is { at: number; ils: number } => isObj(p) && num(p.at) && num(p.ils)).slice(-60) : [],
    checks: Array.isArray(v.checks) ? v.checks.filter((c): c is Record<string, unknown> & { at: number } => isObj(c) && num(c.at)).slice(0, 10).map((c) => ({ at: c.at, ...(num(c.ils) ? { ils: c.ils } : {}), ...(str(c.who) ? { who: str(c.who) } : {}), ...(str(c.error) ? { error: str(c.error) } : {}), ...(c.alert === "drop" || c.alert === "target" ? { alert: c.alert } : {}) })) : [],
  };
}

/** @returns The days of a saved option's search ("2027-03-10 – 2027-03-17", one day, or ""). */
function datesOf(q: unknown): string {
  if (!isObj(q)) return "";
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const from = day(q.depart) || day(q.checkin) || day(q.date);
  const to = day(q.return) || day(q.checkout);
  return from ? (to ? `${from} – ${to}` : from) : "";
}

/** @returns The name a saved option is shown by: the user's own, else the airline / place, else its title. */
export const savedName = (s: Pick<SavedData, "label" | "title" | "card">): string => s.label || s.card.name || s.title;

/**
 * Checks saved options (the Saved tab's list, or the chat card's `items`).
 *
 * @param raw - An array of saved options.
 * @returns The ones that are whole.
 */
export function parseSaved(raw: unknown): SavedData[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedData[] = [];
  for (const s of raw) {
    if (!isObj(s) || typeof s.id !== "string" || (s.kind !== "flight" && s.kind !== "stay" && s.kind !== "tour") || !isObj(s.card)) continue;
    const c = s.card;
    if (!num(c.price) || typeof c.currency !== "string") continue;
    const o = leg(c.out);
    const b = leg(c.back);
    const t = tracking(s.tracking);
    const dates = datesOf(s.query);
    out.push({
      id: s.id, kind: s.kind, savedAt: num(s.savedAt) ? s.savedAt : 0, title: str(s.title), ...(str(s.label) ? { label: str(s.label) } : {}), ...(dates ? { dates } : {}),
      card: {
        name: str(c.name), source: str(c.source), price: c.price, currency: c.currency, people: num(c.people) ? c.people : 1,
        ...(num(c.ils) ? { ils: c.ils } : {}), ...(c.perPerson === true ? { perPerson: true } : {}), ...(o ? { out: o } : {}), ...(b ? { back: b } : {}),
        ...(typeof c.bags === "boolean" ? { bags: c.bags } : {}), ...(num(c.nights) ? { nights: c.nights } : {}), ...(num(c.rating) ? { rating: c.rating } : {}), ...(num(c.hours) ? { hours: c.hours } : {}),
        ...(num(c.weather) ? { weather: c.weather } : {}), ...(str(c.url) ? { url: str(c.url) } : {}),
      },
      ...(t ? { tracking: t } : {}),
    });
  }
  return out;
}

/** One saved option's price for the whole group on one scale (shekels when known, else its own amount). */
export function totalOf(c: SavedCardData): number {
  const v = c.ils ?? c.price;
  return c.perPerson ? v * c.people : v;
}

/** @returns The total travel time in minutes (out and back), or undefined when a leg does not say. */
export function travelMinutes(c: SavedCardData): number | undefined {
  if (!c.out || c.out.minutes === undefined || (c.back && c.back.minutes === undefined)) return undefined;
  return c.out.minutes + (c.back?.minutes ?? 0);
}

/** @returns Every known layover wait (minutes) of a saved flight. */
const waitsOf = (c: SavedCardData): SavedLayoverData[] => [...(c.out?.layovers ?? []), ...(c.back?.layovers ?? [])];

/** The rows of the comparison. */
export type CompareKey = "total" | "person" | "dates" | "out" | "back" | "time" | "hours" | "stops" | "waits" | "longest" | "bags" | "airline" | "source" | "weather" | "rating";

/** One row: a value per option (undefined: not known) and which options have the best value. */
export interface CompareRow {
  key: CompareKey;
  values: Array<number | string | boolean | SavedLayoverData[] | undefined>;
  /** Indexes of the best value(s); empty when the row has no "better" (names) or nothing to compare. */
  best: number[];
}

/**
 * The side-by-side comparison of 2-4 saved options. Lower is better for prices, time, connections and the longest
 * layover; a checked bag beats none; a higher weather score or rating wins. Rows nobody has a value for are left out.
 *
 * @param items - The options (the first {@link COMPARE_MAX}).
 * @returns The rows, in the order the view shows them.
 */
export function compareSaved(items: readonly SavedData[]): CompareRow[] {
  const shown = items.slice(0, COMPARE_MAX);
  const list = shown.map((s) => s.card);
  const pick = (vals: Array<number | undefined>, better: "low" | "high"): number[] => {
    const known = vals.filter((v): v is number => v !== undefined);
    if (known.length < 2 || new Set(known).size < 2) return [];
    const target = better === "low" ? Math.min(...known) : Math.max(...known);
    return vals.flatMap((v, i) => (v === target ? [i] : []));
  };
  const times = (l?: SavedLegData) => (l?.depart ? (l.arrive ? `${l.depart} → ${l.arrive}` : l.depart) : undefined);
  const total = list.map(totalOf);
  const person = list.map((c) => Math.round(totalOf(c) / Math.max(1, c.people)));
  const time = list.map(travelMinutes);
  const stops = list.map((c) => (c.out ? Math.max(c.out.stops, c.back?.stops ?? 0) : undefined));
  const longest = list.map((c) => {
    const w = waitsOf(c).map((l) => l.minutes).filter((m): m is number => m !== undefined);
    return c.out && c.out.stops === 0 && !c.back?.stops ? 0 : w.length ? Math.max(...w) : undefined;
  });
  const bags = list.map((c) => c.bags);
  const bagsKnown = bags.filter((b) => b !== undefined);
  const rows: CompareRow[] = [
    { key: "total", values: total, best: pick(total, "low") },
    { key: "person", values: person, best: pick(person, "low") },
    { key: "dates", values: shown.map((s) => s.dates), best: [] },
    { key: "out", values: list.map((c) => times(c.out)), best: [] },
    { key: "back", values: list.map((c) => times(c.back)), best: [] },
    { key: "time", values: time, best: pick(time, "low") },
    { key: "hours", values: list.map((c) => c.hours), best: [] },
    { key: "stops", values: stops, best: pick(stops, "low") },
    { key: "waits", values: list.map((c) => (waitsOf(c).length ? waitsOf(c) : undefined)), best: [] },
    { key: "longest", values: longest, best: pick(longest, "low") },
    { key: "bags", values: bags, best: bagsKnown.length >= 2 && new Set(bagsKnown).size > 1 ? bags.flatMap((b, i) => (b === true ? [i] : [])) : [] },
    { key: "airline", values: list.map((c) => c.name || undefined), best: [] },
    { key: "source", values: list.map((c) => c.source || undefined), best: [] },
    { key: "weather", values: list.map((c) => c.weather), best: pick(list.map((c) => c.weather), "high") },
    { key: "rating", values: list.map((c) => c.rating), best: pick(list.map((c) => c.rating), "high") },
  ];
  return rows.filter((r) => r.values.some((v) => v !== undefined));
}

/**
 * The sparkline of a price history as an SVG path ("M0,10 L20,4 …"), the cheapest at the bottom of the box.
 *
 * @param history - The prices, oldest first.
 * @param w - Width.
 * @param h - Height.
 * @returns The path, or "" with fewer than two prices.
 */
export function sparkPath(history: ReadonlyArray<{ ils: number }>, w = 80, h = 24): string {
  if (history.length < 2) return "";
  const v = history.map((p) => p.ils);
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const y = (x: number) => (hi > lo ? 2 + ((hi - x) / (hi - lo)) * (h - 4) : h / 2);
  // A higher price sits higher (SVG y grows down), so the line falls when the price drops.
  return v.map((x, i) => `${i ? "L" : "M"}${Math.round((i / (v.length - 1)) * w * 10) / 10},${Math.round(y(x) * 10) / 10}`).join(" ");
}

/** The tracking form. */
export interface TrackForm {
  /** "every": every N hours; "daily": once a day at a time. */
  mode: "every" | "daily";
  hours: number;
  time: string;
  /** Last day ("" none). */
  until: string;
  /** Target in shekels ("" none). */
  target: string;
  /** Drop share in % ("" the default rule). */
  percent: string;
}

/**
 * The body of `POST /api/travel/saved/:id/track`.
 *
 * @param f - The form.
 * @param today - Today, "YYYY-MM-DD" (the last day may not be before it).
 * @returns The body, or what is wrong: hours (1-168), time (HH:MM), until (a past day), target, percent (1-90).
 */
export function trackBody(f: TrackForm, today: string): { ok: true; body: Record<string, unknown> } | { ok: false; error: "hours" | "time" | "until" | "target" | "percent" } {
  let when: string;
  if (f.mode === "every") {
    if (!Number.isInteger(f.hours) || f.hours < 1 || f.hours > 168) return { ok: false, error: "hours" };
    when = `every ${f.hours} hours`;
  } else {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time)) return { ok: false, error: "time" };
    when = `daily ${f.time}`;
  }
  if (f.until && (!/^\d{4}-\d{2}-\d{2}$/.test(f.until) || f.until < today)) return { ok: false, error: "until" };
  const target = f.target.trim() === "" ? undefined : Number(f.target);
  if (target !== undefined && !(target > 0)) return { ok: false, error: "target" };
  const percent = f.percent.trim() === "" ? undefined : Number(f.percent);
  if (percent !== undefined && !(Number.isInteger(percent) && percent >= 1 && percent <= 90)) return { ok: false, error: "percent" };
  return { ok: true, body: { when, ...(f.until ? { until: f.until } : {}), ...(target !== undefined ? { maxIls: Math.round(target) } : {}), ...(percent !== undefined ? { dropPercent: percent } : {}) } };
}

/**
 * The change of each look against the look before it that found a price (the "last checks" list: "−₪120").
 *
 * @param checks - The looks, newest first.
 * @returns Per look, the shekel change, or undefined (a failed look, or no earlier price).
 */
export function checkDeltas(checks: readonly CheckData[]): Array<number | undefined> {
  return checks.map((c, i) => {
    if (c.ils === undefined) return undefined;
    const prev = checks.slice(i + 1).find((x) => x.ils !== undefined);
    return prev ? c.ils - prev.ils! : undefined;
  });
}
