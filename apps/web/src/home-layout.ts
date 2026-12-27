/**
 * The pure half of the Home's edit mode (PersonalHome): which blocks show and in what order, kept on this device only.
 * Until the user saves a layout, the blocks are ordered by need.
 */
/**
 * A saved screen: the blocks' order, the hidden ones, the opt-in ones the user added and the ones made smaller.
 * A block the order does not name comes after; an opt-in one shows only when added (or saved in the order before).
 */
export interface HomeLayout {
  order: string[];
  hidden: string[];
  added?: string[];
  small?: string[];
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

/** @returns All the blocks in the layout's order (hidden ones too); without one, in the screen's own calm order. */
export function sorted<T extends { id: string }>(blocks: readonly T[], layout: HomeLayout | null): T[] {
  return layout ? [...blocks].sort((a, b) => rank(layout.order, a.id) - rank(layout.order, b.id)) : [...blocks];
}

/** A block as the layout sees it: an opt-in one is not on the default screen; `ids` are the names it was saved under. */
export interface LayoutBlock {
  id: string;
  optIn?: boolean;
  ids?: readonly string[];
}

const namesOf = (b: LayoutBlock) => b.ids ?? [b.id];

/** @returns Whether the block is on the screen: not hidden, and if opt-in, added (or part of an older saved order). */
export function isShown(block: LayoutBlock, layout: HomeLayout | null): boolean {
  const names = namesOf(block);
  if (names.every((n) => layout?.hidden.includes(n))) return false;
  return !block.optIn || names.some((n) => layout?.added?.includes(n) || layout?.order.includes(n));
}

/** @returns The layout with the block put on the screen or taken off it. */
export function shownAs(layout: HomeLayout, block: LayoutBlock, on: boolean): HomeLayout {
  const names = namesOf(block);
  const rest = (list: readonly string[]) => list.filter((x) => !names.includes(x));
  const added = block.optIn && on ? [...rest(layout.added ?? []), block.id] : rest(layout.added ?? []);
  return { ...layout, hidden: on ? rest(layout.hidden) : [...rest(layout.hidden), ...names], added };
}

/** @returns The layout with the block made smaller, or back to its size. */
export function resized(layout: HomeLayout, id: string): HomeLayout {
  const small = layout.small ?? [];
  return { ...layout, small: small.includes(id) ? small.filter((x) => x !== id) : [...small, id] };
}

/** @returns The layout as it is kept: without empty lists, and null when it says nothing. */
export function compact(layout: HomeLayout): HomeLayout | null {
  const { order, hidden, added, small } = layout;
  if (!order.length && !hidden.length && !added?.length && !small?.length) return null;
  return { order, hidden, ...(added?.length ? { added } : {}), ...(small?.length ? { small } : {}) };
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
    if (!v || !Array.isArray(v.order) || !Array.isArray(v.hidden)) return null;
    return { order: v.order, hidden: v.hidden, ...(Array.isArray(v.added) ? { added: v.added } : {}), ...(Array.isArray(v.small) ? { small: v.small } : {}) };
  } catch {
    return null;
  }
}

/** Saves the layout (null: back to the calm default) and counts the screen as started. */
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
