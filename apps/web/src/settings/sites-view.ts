/**
 * Settings › Browser and computer › Sites, without React or network: the list the server sends
 * (`GET /api/browser/sites`), and the words and paths the Settings section and the chat surface share, so they are
 * tested on their own.
 */

/** One standing site permission, as the server lists it. */
export interface SiteRow { site: string; level: "open" | "act"; at?: string; source: "always" | "grant" }

/** The answer of `/api/browser/sites`. */
export interface SitesInfo {
  entries: SiteRow[];
  sensitive: { builtIn: Record<string, string[]>; own: string[] };
  blocked: string[];
  /** Adding by hand is for the computer itself; the phone and remote view and remove. */
  canAdd: boolean;
  helperAlways?: boolean;
}

/** The route of the list. */
export const SITES_PATH = "/api/browser/sites";

/**
 * The address that removes one site.
 *
 * @param site - The site as listed (`example.com` or `*.example.com`).
 */
export function removeSitePath(site: string): string {
  return `${SITES_PATH}?site=${encodeURIComponent(site)}`;
}

/**
 * The card's short state: how many allowed and blocked sites, in the owner's language.
 *
 * @param info - The list.
 * @param he - Hebrew words when true.
 */
export function sitesStateWord(info: Pick<SitesInfo, "entries" | "blocked">, he: boolean): string {
  const a = info.entries.length;
  const b = info.blocked.length;
  return he ? `${a} מותרים · ${b} חסומים` : `${a} allowed · ${b} blocked`;
}
