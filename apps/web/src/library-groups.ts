/**
 * The library store's groups (REDESIGN_PLAN, colour-coded pages): the catalog is split by category in a fixed order
 * and can be narrowed to what is installed or still available. Pure, so it can be tested without a browser.
 */

/** Known categories in the order the page shows them; an unknown (plugin) category goes after them, in catalog order. */
export const LIB_CATEGORIES = ["engine", "language", "web", "ai"] as const;

/** The filter choices of the page. */
export type LibFilter = "all" | "installed" | "available";

/** The part of a catalog entry that decides its group and filter. */
export interface LibEntryLike {
  category: string;
  installed: unknown | null;
}

/**
 * Splits the catalog into non-empty groups.
 *
 * @param catalog - Every catalog entry.
 * @param filter - `installed` keeps installed ones, `available` the rest, `all` everything.
 * @returns The groups: known categories first (in {@link LIB_CATEGORIES} order), then others as they appear; each
 *   group keeps the catalog's own order. Groups with no entry are left out.
 */
export function groupLibraries<T extends LibEntryLike>(catalog: readonly T[], filter: LibFilter = "all"): Array<{ category: string; entries: T[] }> {
  const kept = catalog.filter((c) => filter === "all" || (filter === "installed") === Boolean(c.installed));
  const seen = kept.map((c) => c.category);
  const known = LIB_CATEGORIES.filter((k) => seen.includes(k)) as string[];
  const others = [...new Set(seen)].filter((k) => !known.includes(k));
  return [...known, ...others].map((category) => ({ category, entries: kept.filter((c) => c.category === category) }));
}
