/**
 * The filters of the Designs canvas (Roee, 8.12): everything, recently approved, not yet approved, a date range and one
 * category. A filter hides boards and the rows re-pack (the canvas stays one board); this file is the pure rule, shared
 * by the app's canvas, its phone view and its chat card. No DOM.
 */
import { designBucket } from "./design-tab.js";
import { canvasCategoryOf, type CanvasProposal, type CanvasRowOptions } from "./design-canvas.js";

/** Which designs by approval: all, the ones approved lately, or the ones not approved yet (waiting, needs changes, rejected). */
export type CanvasStatusFilter = "all" | "recent" | "notYet";

/** A canvas filter. `from` and `to` are `YYYY-MM-DD` days (inclusive; "" = open); `category` is a category id ("" = every category). */
export interface CanvasFilter {
  status: CanvasStatusFilter;
  from: string;
  to: string;
  category: string;
}

/** No filter: everything. */
export const CANVAS_FILTER_ALL: CanvasFilter = { status: "all", from: "", to: "", category: "" };

/** How many days back "recently approved" reaches. */
export const CANVAS_RECENT_DAYS = 7;

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A stored filter made safe (the session's saved value, or anything).
 *
 * @param raw - Anything (e.g. parsed from session storage).
 * @returns A valid filter; broken fields fall back to "no filter".
 */
export function safeCanvasFilter(raw: unknown): CanvasFilter {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const day = (v: unknown) => (typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v)) ? v : "");
  const status = r.status === "recent" || r.status === "notYet" ? r.status : "all";
  return { status, from: day(r.from), to: day(r.to), category: typeof r.category === "string" ? r.category.slice(0, 40) : "" };
}

/**
 * @param f - A filter.
 * @returns Whether it hides nothing.
 */
export function isCanvasFilterOff(f: CanvasFilter): boolean {
  return f.status === "all" && !f.from && !f.to && !f.category;
}

/**
 * Whether a design passes the filter.
 *
 * @param p - The design.
 * @param f - The filter.
 * @param now - The time now (ms), for "recently".
 * @returns True to draw it.
 */
export function matchesCanvasFilter(p: CanvasProposal, f: CanvasFilter, now: number): boolean {
  const bucket = designBucket(p.state);
  const at = Date.parse(p.receivedAt);
  if (f.status === "recent" && (bucket === "waiting" || bucket === "ended" || !(at >= now - CANVAS_RECENT_DAYS * DAY_MS))) return false;
  if (f.status === "notYet" && !(bucket === "waiting" || p.state === "rejected")) return false;
  // The range is by calendar day, inclusive at both ends; a design with no date is outside any range.
  if (f.from || f.to) {
    if (Number.isNaN(at)) return false;
    const day = new Date(at).toISOString().slice(0, 10);
    if ((f.from && day < f.from) || (f.to && day > f.to)) return false;
  }
  if (f.category && canvasCategoryOf(p) !== f.category) return false;
  return true;
}

/**
 * The row options of a filter, for `canvasRows` (the category function is always the real categories).
 *
 * @param f - The filter.
 * @param now - The time now (ms).
 */
export function canvasRowOptions(f: CanvasFilter, now: number): CanvasRowOptions {
  const o: CanvasRowOptions = { categoryOf: canvasCategoryOf };
  if (!isCanvasFilterOff(f)) o.keep = (p) => matchesCanvasFilter(p, f, now);
  if (f.status === "notYet") o.withRejected = true;
  return o;
}
