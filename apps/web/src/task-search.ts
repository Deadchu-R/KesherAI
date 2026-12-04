/**
 * Pure helpers for the task inbox's list (pages/TaskInboxPage.tsx): the search box, the "waiting for my approval"
 * section and the "last checked" line of the "Refresh now" button (RefreshNow.tsx).
 */
import type { InboxTaskView } from "@kesher/shared";

/** Lower-cases and folds the text a search compares (Hebrew niqqud, accents and extra spaces do not matter). */
function fold(s: string): string {
  return s.normalize("NFKD").replace(/[̀-֑ͯ-ׇ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The text a task is found by: its id, title, own name, executor, status and category, plus the words the page shows
 * for them (the executor's and status's names in Hebrew or English, the category's name).
 *
 * @param t - The task.
 * @param shown - The words the page shows for it (status chip, executor and category names).
 */
export function taskSearchText(t: InboxTaskView, shown: readonly string[] = []): string {
  return fold([t.id, t.title, t.label?.name ?? "", t.runBy, t.executor, t.status, t.category ?? "", ...shown].join(" "));
}

/**
 * Whether a task's search text holds every word of the query (in any order). An empty query matches everything.
 * A partial id works: "35" or "r-20261203-35" find `r-20261203-35`.
 *
 * @param text - The task's text ({@link taskSearchText}).
 * @param query - What Roee typed.
 */
export function matchesQuery(text: string, query: string): boolean {
  const words = fold(query).split(" ").filter(Boolean);
  return words.every((w) => text.includes(w));
}

/**
 * One piece of a search result: the text and whether the query's words sit in it. For React's key the index is enough
 * (the pieces are rebuilt on every keystroke, so nothing is kept between renders).
 */
export interface SearchHit {
  text: string;
  hit: boolean;
}

/**
 * Splits a line into pieces around the query's words, to show the matches highlighted: "flight grid" with the query
 * "grid" gives [{ text: "flight ", hit: false }, { text: "grid", hit: true }]. Every word is found where it really
 * stands (folded, so niqqud, case and dashes do not matter), left to right, and the rest stays plain text.
 *
 * @param line - The words as the page shows them (already {@link fold}ed's source: the raw display text).
 * @param query - What Roee typed; empty or unmatched words are ignored.
 * @returns The pieces in order; an unchanged line comes back as one piece.
 */
export function hitPieces(line: string, query: string): SearchHit[] {
  const folded = fold(line);
  const words = fold(query).split(" ").filter(Boolean);
  const pieces: SearchHit[] = [];
  let i = 0;
  for (const w of words) {
    const at = folded.indexOf(w, i);
    if (at < 0) continue;
    const end = at + w.length;
    if (at > i) pieces.push({ text: line.slice(i, at), hit: false });
    pieces.push({ text: line.slice(at, end), hit: true });
    i = end;
  }
  if (!pieces.length) return [{ text: line, hit: false }];
  if (i < line.length) pieces.push({ text: line.slice(i), hit: false });
  return pieces;
}

/**
 * The tasks waiting for Roee's own "Run" (the hub's `waiting-run` state, tasks-sync.ts): Antigravity tasks that wait,
 * that are not queued and have no open ask. They start only on his tap, never by themselves.
 *
 * @param tasks - The inbox's tasks.
 */
export function waitingForRun(tasks: readonly InboxTaskView[]): InboxTaskView[] {
  return tasks.filter((t) => t.runBy === "antigravity" && t.status === "waiting" && !t.queued);
}

/**
 * "Last checked" words: "just now", "1 minute ago", "N minutes ago", "N hours ago".
 *
 * @param at - When the last check was (ms), or undefined when there was none.
 * @param now - The time now (ms).
 * @returns The Hebrew and English words.
 */
export function checkedAgo(at: number | undefined, now: number): { he: string; en: string } {
  if (!at) return { he: "עוד לא נבדק", en: "Not checked yet" };
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 1) return { he: "נבדק עכשיו", en: "Checked just now" };
  if (min < 60) return min === 1 ? { he: "נבדק לפני דקה", en: "Checked 1 minute ago" } : { he: `נבדק לפני ${min} דקות`, en: `Checked ${min} minutes ago` };
  const h = Math.floor(min / 60);
  return h === 1 ? { he: "נבדק לפני שעה", en: "Checked 1 hour ago" } : { he: `נבדק לפני ${h} שעות`, en: `Checked ${h} hours ago` };
}
