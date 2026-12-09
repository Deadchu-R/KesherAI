/**
 * The Downloads page's state filter (REDESIGN_PLAN, colour-coded pages): the page already splits the downloads into
 * running, waiting (queued and paused), finished and failed; this narrows it to one of them so a long history on a
 * phone does not hide what runs now. Pure, so it can be tested without a browser. The state ids are also hues in
 * category-hue.ts.
 */

/** The page's states in display order. */
export const DOWNLOAD_STATES = ["running", "waiting", "finished", "failed"] as const;
export type DownloadState = (typeof DOWNLOAD_STATES)[number];

/** The filter choices of the page. */
export type DownloadFilter = "all" | DownloadState;

/** The lists of the page, as `groupDownloads` gives them. */
export interface GroupsLike {
  running: readonly unknown[];
  queued: readonly unknown[];
  paused: readonly unknown[];
  finished: readonly unknown[];
  failed: readonly unknown[];
}

/**
 * How many downloads are in each state, for the filter's labels.
 *
 * @param g - The page's lists.
 * @returns A count per state (queued and paused count as waiting).
 */
export function countDownloadStates(g: GroupsLike): Record<DownloadState, number> {
  return { running: g.running.length, waiting: g.queued.length + g.paused.length, finished: g.finished.length, failed: g.failed.length };
}

/**
 * Narrows the page's lists to one state: the other lists become empty, so the page shows only that section.
 *
 * @param g - The page's lists.
 * @param filter - One state, or `all`.
 * @returns The same lists with the other states emptied (the input is not changed).
 */
export function filterDownloadGroups<G extends GroupsLike>(g: G, filter: DownloadFilter): G {
  if (filter === "all") return g;
  const keep = (s: DownloadState) => filter === s;
  return {
    ...g,
    running: keep("running") ? g.running : [],
    queued: keep("waiting") ? g.queued : [],
    paused: keep("waiting") ? g.paused : [],
    finished: keep("finished") ? g.finished : [],
    failed: keep("failed") ? g.failed : [],
  };
}
