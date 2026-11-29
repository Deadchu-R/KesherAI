/**
 * The date grid of a return trip (like Skyscanner's and Google Flights'): rows are departure days, columns are return
 * days, each cell the cheapest round-trip price for that pair. Pure: the entries come from Travelpayouts' fares (flights.ts)
 * or from the pages the private browser read (flight-sites.ts), so it runs in tests with no network.
 *
 * A pair no source priced is simply not in `cells` (the page shows "—"). KesherAI never books.
 */
import type { FlightSource } from "./flight-sites.js";

/** The most days on one axis (a whole month). */
export const GRID_MAX_DAYS = 31;
/** The widest spread around the chosen dates, in days. */
export const GRID_MAX_SPREAD = 7;

/** One priced date pair. Prices are USD for the whole trip as the source gives them. */
export interface GridEntry {
  depart: string;
  back: string;
  price: number;
  source: FlightSource;
  /** Connections on the way out (0 = direct). */
  transfers?: number;
  airline?: string;
  /** A page to open (https, on the source's own site). */
  url?: string;
}

/** The cheapest entry of a pair. */
export type GridCell = Omit<GridEntry, "depart" | "back">;

/** What the surface draws. */
export interface FlightGrid {
  /** "around": ± days around the chosen dates; "month": a whole departure month against the return month. */
  mode: "around" | "month";
  /** Rows, oldest first. */
  departDates: string[];
  /** Columns, oldest first. */
  returnDates: string[];
  /** `"<depart>|<back>"` → the cheapest cell; a pair with no price is absent. */
  cells: Record<string, GridCell>;
  /** The sources that priced at least one cell. */
  sources: FlightSource[];
  /** The pair the user asked for (around mode), to mark in the grid. */
  chosen?: { depart: string; back: string };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** @returns The key of a date pair in {@link FlightGrid.cells}. */
export const gridKey = (depart: string, back: string): string => `${depart}|${back}`;

/** @returns `date` moved by `days`, as YYYY-MM-DD (UTC, so a time zone never moves a day). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** @returns The days from `from` to `to` inclusive (at most {@link GRID_MAX_DAYS}). */
function range(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < GRID_MAX_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
}

/** @returns The first and last day of "YYYY-MM". */
function monthSpan(m: string): [string, string] {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  return [`${m}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)];
}

/** What the axes are made from: chosen dates and a spread, or a departure month (and a return month). */
export type GridAxesInput = { depart: string; back: string; spread: number; today: string } | { month: string; returnMonth: string; today: string };

/**
 * The two axes. Days before `today` are left out; a return day on or before the first departure day is left out.
 *
 * @param i - Around chosen dates (`spread` is clamped to 1..{@link GRID_MAX_SPREAD}) or a whole month.
 * @returns The rows and the columns.
 */
export function gridAxes(i: GridAxesInput): { mode: "around" | "month"; departDates: string[]; returnDates: string[] } {
  let mode: "around" | "month";
  let dep: string[];
  let ret: string[];
  if ("depart" in i) {
    const s = Math.min(GRID_MAX_SPREAD, Math.max(1, Math.round(i.spread) || 3));
    mode = "around";
    dep = range(addDays(i.depart, -s), addDays(i.depart, s));
    ret = range(addDays(i.back, -s), addDays(i.back, s));
  } else {
    mode = "month";
    const [a, b] = monthSpan(i.month);
    const [c, d] = monthSpan(i.returnMonth);
    dep = range(a, b);
    ret = range(c, d);
  }
  const departDates = dep.filter((d) => d >= i.today);
  const first = departDates[0];
  return { mode, departDates, returnDates: ret.filter((d) => d >= i.today && (!first || d > first)) };
}

/** @returns The distinct "YYYY-MM" months of some days, in order. */
export const monthsOf = (days: readonly string[]): string[] => [...new Set(days.map((d) => d.slice(0, 7)))];

/**
 * Fills the grid: for each pair on the axes the cheapest entry wins (a cheaper one from another source replaces it).
 * Entries off the axes, with a return not after the departure, or with no price are ignored.
 *
 * @param axes - From {@link gridAxes}.
 * @param entries - Priced pairs from any source.
 * @param chosen - The pair the user asked for, to mark.
 */
export function buildGrid(axes: { mode: "around" | "month"; departDates: string[]; returnDates: string[] }, entries: readonly GridEntry[], chosen?: { depart: string; back: string }): FlightGrid {
  const dep = new Set(axes.departDates);
  const ret = new Set(axes.returnDates);
  const cells: Record<string, GridCell> = {};
  for (const e of entries) {
    if (!(e.price > 0) || !DAY.test(e.depart) || !DAY.test(e.back) || e.back <= e.depart || !dep.has(e.depart) || !ret.has(e.back)) continue;
    const k = gridKey(e.depart, e.back);
    if (!cells[k] || e.price < cells[k]!.price) {
      const { depart: _d, back: _b, ...cell } = e;
      cells[k] = cell;
    }
  }
  const sources = [...new Set(Object.values(cells).map((c) => c.source))];
  return { mode: axes.mode, departDates: axes.departDates, returnDates: axes.returnDates, cells, sources, ...(chosen ? { chosen } : {}) };
}
