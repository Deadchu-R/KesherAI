/**
 * The pure half of the Home's edit mode (PersonalHome): which blocks show and in what order, kept on this device only.
 * Until the user saves a layout, the blocks are ordered by need.
 */
import { byNeed } from "./home-today";

/** A saved screen: the blocks' order and the hidden ones. A block it does not name comes after, shown. */
export interface HomeLayout {
  order: string[];
  hidden: string[];
}

/** The empty start's choices: what each one puts on the screen. */
export const PRESETS: ReadonlyArray<{ id: string; title: [string, string]; layout: HomeLayout }> = [
  { id: "student", title: ["לימודים", "Student"], layout: { order: ["today", "needs", "study", "running"], hidden: ["development", "computer"] } },
  { id: "developer", title: ["פיתוח", "Developer"], layout: { order: ["needs", "running", "development", "today", "computer"], hidden: ["study"] } },
  { id: "everyday", title: ["יומיום", "Everyday"], layout: { order: ["today", "needs", "running"], hidden: ["study", "development", "computer"] } },
];

const rank = (order: readonly string[], id: string) => {
  const i = order.indexOf(id);
  return i < 0 ? order.length : i;
};

/** @returns All the blocks in the layout's order (hidden ones too); without a layout, by need. */
export function sorted<T extends { id: string; count: number }>(blocks: readonly T[], layout: HomeLayout | null): T[] {
  return layout ? [...blocks].sort((a, b) => rank(layout.order, a.id) - rank(layout.order, b.id)) : byNeed(blocks);
}

/**
 * @param order - All blocks' ids as they stand now.
 * @param peers - The ids it moves among (the shown ones of its column), in that order.
 * @param id - The block to move.
 * @param by - -1 up, 1 down.
 * @returns The new order (the same one at an end).
 */
export function moved(order: readonly string[], peers: readonly string[], id: string, by: -1 | 1): string[] {
  const other = peers[peers.indexOf(id) + by];
  return other === undefined || !peers.includes(id) ? [...order] : order.map((x) => (x === id ? other : x === other ? id : x));
}

const KEY = "kesher-home-layout";
const STARTED = "kesher-home-started";

/** @returns The saved layout; null when there is none (or storage is closed). */
export function loadLayout(): HomeLayout | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<HomeLayout> | null;
    return v && Array.isArray(v.order) && Array.isArray(v.hidden) ? { order: v.order, hidden: v.hidden } : null;
  } catch {
    return null;
  }
}

/** Saves the layout (null: back to ordering by need) and counts the screen as started. */
export function saveLayout(layout: HomeLayout | null): void {
  try {
    if (layout) localStorage.setItem(KEY, JSON.stringify(layout));
    else localStorage.removeItem(KEY);
    localStorage.setItem(STARTED, "1");
  } catch {
    // Private mode: the choice lasts until the page is left.
  }
}

/** @returns Whether the empty start was already answered here. */
export function started(): boolean {
  try {
    return localStorage.getItem(STARTED) === "1";
  } catch {
    return true;
  }
}
