/**
 * The plugin store's state filter and colour (REDESIGN_PLAN, colour-coded pages): each plugin is installed, has an
 * update, or is still available, and the list can be narrowed to one of them. Pure, so it can be tested without a
 * browser.
 */

/** A plugin's state; the ids are also hues in category-hue.ts. */
export type PluginState = "installed" | "update" | "available";

/** The filter choices of the page. */
export type PluginFilter = "all" | PluginState;

/** The part of a store item that decides its state. */
export interface StateLike {
  installedVersion: string | null;
  updateAvailable: boolean;
}

/**
 * The state of a plugin.
 *
 * @param p - The store item.
 * @returns `update` when a newer version exists, `installed` when it is here and current, else `available`.
 */
export function pluginState(p: StateLike): PluginState {
  if (p.installedVersion && p.updateAvailable) return "update";
  return p.installedVersion ? "installed" : "available";
}

/**
 * Narrows a list to one state.
 *
 * @param items - The store items (any order; the order is kept).
 * @param filter - One state, or `all`.
 * @returns The items of that state.
 */
export function filterByState<T extends StateLike>(items: readonly T[], filter: PluginFilter): T[] {
  return filter === "all" ? [...items] : items.filter((p) => pluginState(p) === filter);
}

/**
 * How many items are in each state, for the filter's labels.
 *
 * @param items - The store items.
 * @returns A count per state.
 */
export function countByState(items: readonly StateLike[]): Record<PluginState, number> {
  const n: Record<PluginState, number> = { installed: 0, update: 0, available: 0 };
  for (const p of items) n[pluginState(p)]++;
  return n;
}
