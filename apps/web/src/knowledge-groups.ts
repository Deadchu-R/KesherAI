/**
 * Knowledge bases grouped by where their text comes from (REDESIGN_PLAN, colour-coded pages). A base has no
 * category of its own, so the group is derived from its sources: only folders, only web pages, or both. Pure, so it
 * can be tested without a browser.
 */

/** The groups, in the order the page shows them. The ids are also hues in category-hue.ts. */
export const KB_KINDS = ["folders", "web", "mixed"] as const;
export type KbKind = (typeof KB_KINDS)[number];

/** The part of a knowledge base that decides its group. */
export interface KbSources {
  folders: string[];
  urls: string[];
}

/**
 * The group of a base.
 *
 * @param b - The base's sources.
 * @returns `web` when it has only pages, `folders` when it has only folders (or nothing yet), else `mixed`.
 */
export function kbKind(b: KbSources): KbKind {
  if (b.urls.length && b.folders.length) return "mixed";
  return b.urls.length ? "web" : "folders";
}

/**
 * Splits the bases into the non-empty groups, in {@link KB_KINDS} order, keeping each base's own order inside.
 *
 * @param bases - Every base.
 * @param only - One group to keep, or `all`.
 * @returns The groups that have at least one base.
 */
export function groupBases<T extends KbSources>(bases: readonly T[], only: KbKind | "all" = "all"): Array<{ kind: KbKind; bases: T[] }> {
  return KB_KINDS.filter((k) => only === "all" || only === k)
    .map((kind) => ({ kind, bases: bases.filter((b) => kbKind(b) === kind) }))
    .filter((g) => g.bases.length > 0);
}
