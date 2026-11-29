import type { Fare } from "./flights.js";

/**
 * Split and self-transfer search over month price data (docs/WORK_LIST.md, travel T5). Pure: no network, no clock.
 *
 * From the cheapest fares per day (flights.ts) it builds every way to make the trip and ranks them by total price:
 * one ticket (direct or with a connection), a return ticket, two separate one-ways, and a self-made connection through
 * a hub city, the second ticket 0-3 days after the first lands. Self-transfer options always carry the warnings the
 * surface must show (separate tickets: no protection if the first is late, visa for the hub, bags re-checked, enough
 * time to connect). KesherAI only searches; the user books on the site.
 */

/** The ways an option is made. */
export type OptionKind = "direct" | "connection" | "round-trip" | "one-ways" | "self-transfer";

/** What the user must know before a self-transfer (the surface shows each as a line of the warning sheet). */
export type SplitWarning = "self-transfer" | "check-visa" | "recheck-bags" | "min-connection";

/** Every self-transfer option carries all of these. */
export const SELF_TRANSFER_WARNINGS: readonly SplitWarning[] = ["self-transfer", "check-visa", "recheck-bags", "min-connection"];

/** Default shortest time between landing and the next flight on a separate ticket (hours). */
export const MIN_CONNECTION_HOURS = 3;
/** Longest wait in the hub, in days (0-3). */
export const MAX_GAP_DAYS = 3;

/** One ticket of an option. */
export interface OptionLeg {
  from: string;
  to: string;
  /** Departure day ("2027-03-12"). */
  date: string;
  departAt: string;
  /** For a return ticket. */
  returnDate?: string;
  price: number;
  airline: string;
  flightNumber: string;
  transfers: number;
  returnTransfers?: number;
  /** The fare's page on Aviasales, opened in the incognito browser later (T7). */
  url?: string;
}

/** One way to make the trip. */
export interface FlightOption {
  kind: OptionKind;
  /** Sum of the tickets, in the fares' currency. */
  total: number;
  /** No connection on any ticket. */
  direct: boolean;
  legs: OptionLeg[];
  /** Self-transfer: the hub city or airport. */
  hub?: string;
  /** Self-transfer: hours from landing in the hub to the next departure (from the fares' times). */
  gapHours?: number;
  /** Self-transfer: days between the two departures (0-3). */
  gapDays?: number;
  warnings: SplitWarning[];
}

/** What the search needs. All fares are in one currency. */
export interface SplitInput {
  from: string;
  to: string;
  /** A return trip (then `roundTrips` and `back` are used). */
  returnTrip: boolean;
  /** One-way fares from → to in the departure month. */
  out: Fare[];
  /** One-way fares to → from in the return month. */
  back?: Fare[];
  /** Return tickets from → to (departure month, back in the return month). */
  roundTrips?: Fare[];
  /** Self-transfer candidates: one-ways from → hub and hub → to in the departure month. */
  hubs?: Array<{ hub: string; first: Fare[]; second: Fare[] }>;
  /** Longest wait in the hub, days (0-3, default 3). */
  maxGapDays?: number;
  /** Shortest connection, hours (default 3). */
  minConnectionHours?: number;
  /** How many options to keep (default 20); the cheapest of each kind is always kept too. */
  limit?: number;
}

/** One day of the price calendar. */
export interface CalendarDay {
  date: string;
  /** The cheapest fare that day. */
  price: number;
  /** The cheapest direct fare that day, or null when none was found. */
  direct: number | null;
  airline: string;
  transfers: number;
}

const DAY_MS = 86_400_000;

/** @returns Whole days from day `a` to day `b` ("YYYY-MM-DD"). */
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** @returns Whether a fare has no connection (both ways for a return ticket). */
export function isDirect(f: Fare): boolean {
  return f.transfers === 0 && (f.returnTransfers ?? 0) === 0;
}

/** @returns When the fare's (outbound) flight lands, ms; its departure when the duration is not known. */
function landsAt(f: Fare): number {
  return Date.parse(f.departAt) + (f.minutes ?? 0) * 60_000;
}

/** A fare as an option leg. */
function leg(f: Fare): OptionLeg {
  return {
    from: f.origin,
    to: f.destination,
    date: f.date,
    departAt: f.departAt,
    ...(f.returnDate ? { returnDate: f.returnDate } : {}),
    price: f.price,
    airline: f.airline,
    flightNumber: f.flightNumber,
    transfers: f.transfers,
    ...(f.returnTransfers !== undefined ? { returnTransfers: f.returnTransfers } : {}),
    ...(f.url ? { url: f.url } : {}),
  };
}

/** @returns An option from its tickets. */
function option(kind: OptionKind, fares: Fare[], extra: Partial<FlightOption> = {}): FlightOption {
  return { kind, total: Math.round(fares.reduce((s, f) => s + f.price, 0) * 100) / 100, direct: fares.every(isDirect), legs: fares.map(leg), warnings: [], ...extra };
}

/**
 * The price calendar of a month: per day, the cheapest fare and the cheapest direct one.
 *
 * @param fares - Fares of one route (any order).
 * @returns The days with a price, by date.
 */
export function monthCalendar(fares: Fare[]): CalendarDay[] {
  const days = new Map<string, CalendarDay>();
  for (const f of fares) {
    const d = days.get(f.date);
    const direct = isDirect(f) ? f.price : null;
    if (!d) {
      days.set(f.date, { date: f.date, price: f.price, direct, airline: f.airline, transfers: f.transfers });
      continue;
    }
    if (f.price < d.price) Object.assign(d, { price: f.price, airline: f.airline, transfers: f.transfers });
    if (direct !== null && (d.direct === null || direct < d.direct)) d.direct = direct;
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The cheapest fare leaving on or after a time, from fares sorted by departure.
 *
 * @param sorted - Fares sorted by `departAt`, with `suffixMin[i]` the index of the cheapest at or after i.
 * @param suffixMin - See above.
 * @param afterMs - Earliest departure, ms.
 * @returns The fare, or undefined.
 */
function cheapestAfter(sorted: Fare[], suffixMin: number[], afterMs: number): Fare | undefined {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Date.parse(sorted[mid]!.departAt) < afterMs) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[suffixMin[lo]!] : undefined;
}

/** Fares sorted by departure, with the index of the cheapest at or after each one. */
function byDeparture(fares: Fare[]): { sorted: Fare[]; suffixMin: number[] } {
  const sorted = [...fares].sort((a, b) => Date.parse(a.departAt) - Date.parse(b.departAt));
  const suffixMin: number[] = new Array<number>(sorted.length);
  for (let i = sorted.length - 1; i >= 0; i--) suffixMin[i] = i + 1 < sorted.length && sorted[suffixMin[i + 1]!]!.price <= sorted[i]!.price ? suffixMin[i + 1]! : i;
  return { sorted, suffixMin };
}

/**
 * Self-made connections through one hub: the second ticket leaves the hub 0-`maxGap` days after the first, at least
 * `minHours` after it lands.
 */
function viaHub(hub: string, first: Fare[], second: Fare[], maxGap: number, minHours: number): Array<{ a: Fare; b: Fare; gapHours: number; gapDays: number }> {
  const out: Array<{ a: Fare; b: Fare; gapHours: number; gapDays: number }> = [];
  for (const a of first) {
    const lands = landsAt(a);
    for (const b of second) {
      const gapDays = dayDiff(a.date, b.date);
      if (gapDays < 0 || gapDays > maxGap) continue;
      const gapHours = Math.round(((Date.parse(b.departAt) - lands) / 3_600_000) * 10) / 10;
      if (!(gapHours >= minHours)) continue;
      out.push({ a, b, gapHours, gapDays });
    }
  }
  return out;
}

/**
 * All the ways to make the trip from the month data, cheapest first.
 *
 * @param input - The fares (see `SplitInput`).
 * @returns The ranked options: the `limit` cheapest, plus the cheapest of each kind not among them.
 */
export function splitSearch(input: SplitInput): FlightOption[] {
  const maxGap = Math.max(0, Math.min(MAX_GAP_DAYS, Math.floor(input.maxGapDays ?? MAX_GAP_DAYS)));
  const minHours = input.minConnectionHours ?? MIN_CONNECTION_HOURS;
  const limit = Math.max(1, input.limit ?? 20);
  const all: FlightOption[] = [];
  const back = input.returnTrip ? byDeparture(input.back ?? []) : undefined;
  /** The cheapest one-way home leaving at least a day after `afterMs` lands (a stay of one night or more). */
  const home = (afterMs: number) => (back ? cheapestAfter(back.sorted, back.suffixMin, afterMs) : undefined);

  if (!input.returnTrip) {
    for (const f of input.out) all.push(option(isDirect(f) ? "direct" : "connection", [f]));
  } else {
    for (const f of input.roundTrips ?? []) if (f.returnDate) all.push(option("round-trip", [f]));
    for (const f of input.out) {
      const b = home(Date.parse(`${f.date}T00:00:00Z`) + DAY_MS);
      if (b && dayDiff(f.date, b.date) >= 1) all.push(option("one-ways", [f, b]));
    }
  }

  for (const h of input.hubs ?? []) {
    const hub = h.hub.toUpperCase();
    if (hub === input.from.toUpperCase() || hub === input.to.toUpperCase()) continue;
    for (const c of viaHub(hub, h.first, h.second, maxGap, minHours)) {
      const fares = [c.a, c.b];
      if (input.returnTrip) {
        const b = home(Date.parse(`${c.b.date}T00:00:00Z`) + DAY_MS);
        if (!b) continue;
        fares.push(b);
      }
      all.push(option("self-transfer", fares, { hub, gapHours: c.gapHours, gapDays: c.gapDays, warnings: [...SELF_TRANSFER_WARNINGS] }));
    }
  }

  // Cheapest first; on a tie fewer tickets, then the earlier departure.
  all.sort((x, y) => x.total - y.total || x.legs.length - y.legs.length || x.legs[0]!.departAt.localeCompare(y.legs[0]!.departAt));
  const kept = all.slice(0, limit);
  for (const kind of new Set(all.map((o) => o.kind))) if (!kept.some((o) => o.kind === kind)) kept.push(all.find((o) => o.kind === kind)!);
  return kept;
}
