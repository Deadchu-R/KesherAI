/**
 * The pure parts of "What reaches the phone" (Settings › Notifications and the chat's `notify-categories` surface that
 * the `notify_categories_status` tool opens): the rows the card shows and the chat item for the tool's result. No
 * React and no network here, so it is tested on its own.
 */
import { NOTIFY_CATEGORIES, categorySwitches, type NotifyCategory, type NotifyCategorySwitches } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `notify_categories_status` chat tool sets. */
export const NOTIFY_CATEGORIES_KIND = "notify-categories";

/** One row of the card: a category, its switch now, and the group it belongs to by default. */
export interface CategoryRow {
  id: NotifyCategory;
  he: string;
  en: string;
  hintHe: string;
  hintEn: string;
  /** The switch now: true = it reaches the phone. */
  on: boolean;
  /** The board's group: "phone" (reaches the phone by default) or "pc" (quiet in the PC's list by default). */
  group: "phone" | "pc";
}

/**
 * The card's rows in the board's order (6 phone categories, then the 3 quiet ones).
 *
 * @param switches - The categories from `GET /api/notifications` (missing ones use their default).
 * @returns Nine rows.
 */
export function categoryRows(switches?: NotifyCategorySwitches): CategoryRow[] {
  const on = categorySwitches(switches);
  return NOTIFY_CATEGORIES.map((c) => ({ id: c.id, he: c.he, en: c.en, hintHe: c.hintHe, hintEn: c.hintEn, on: on[c.id], group: c.phone ? "phone" : "pc" }));
}

/**
 * How many categories reach the phone now (the card's summary line).
 *
 * @param rows - The rows.
 * @returns Count of rows switched on.
 */
export function phoneCount(rows: readonly CategoryRow[]): number {
  return rows.filter((r) => r.on).length;
}

/**
 * The chat item for the tool's result, or undefined when the step is not the tool, failed, or has no read time.
 *
 * @param tool - The step's tool name.
 * @param ok - Whether the step worked.
 * @param extra - The step's surface data (`{ kind: "notify-categories", data: { at } }`).
 */
export function categoriesFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "notify_categories_status" || !ok || extra?.surface?.kind !== NOTIFY_CATEGORIES_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: NOTIFY_CATEGORIES_KIND, id: `notify-categories-${at}`, title: "What reaches the phone", data: JSON.stringify({ at }) };
}
