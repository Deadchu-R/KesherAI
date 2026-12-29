/**
 * Helpers of the "next edit" card in the code editor (a bottom sheet on a phone): apply an edit to the text and
 * show what it changes. Pure, so they are tested without the page. The edit shape matches
 * `packages/core/src/next-edit.ts` (lines `startLine`..`endLine`, 1-based inclusive, become `text`;
 * `endLine = startLine - 1` inserts before `startLine`).
 */

/** One suggested edit from `/api/code/next-edit`. */
export interface NextEdit {
  startLine: number;
  endLine: number;
  text: string;
}

/** One recent change of the open file: the changed lines before and after (memory only). */
export interface RecentChange {
  before: string;
  after: string;
}
/** How many changes the editor keeps, and the longest text of each side. */
export const RECENT_CHANGES_KEPT = 5;
const CHANGE_CHARS = 600;

/**
 * Adds the change from `before` to `after` to `list` (newest last): only the lines that differ, cut in length.
 * Nothing is added when the text is the same. Returns a new list; `list` is not changed.
 */
export function addRecentChange(list: RecentChange[], before: string, after: string): RecentChange[] {
  if (before === after) return list;
  const a = before.split("\n");
  const b = after.split("\n");
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const cut = (l: string[]) => l.slice(s, l.length - e).join("\n").slice(0, CHANGE_CHARS);
  return [...list, { before: cut(a), after: cut(b) }].slice(-RECENT_CHANGES_KEPT);
}

/**
 * The file's text with the edit applied.
 *
 * @param doc - The current text.
 * @param e - The edit.
 * @returns The new text, or null when the edit no longer fits the text (the file changed meanwhile).
 */
export function applyNextEdit(doc: string, e: NextEdit): string | null {
  const lines = doc.split("\n");
  if (e.startLine < 1 || e.startLine > lines.length + 1 || e.endLine < e.startLine - 1 || e.endLine > lines.length) return null;
  const insert = e.text === "" && e.endLine >= e.startLine ? [] : e.text.split("\n");
  return [...lines.slice(0, e.startLine - 1), ...insert, ...lines.slice(e.endLine)].join("\n");
}

/** How many lines the edit adds and removes ("+2/-1" on the card). */
export function editStats(doc: string, e: NextEdit): { added: number; removed: number } {
  const removed = Math.max(0, e.endLine - e.startLine + 1);
  const added = e.text === "" && removed > 0 ? 0 : e.text.split("\n").length;
  return { added, removed };
}

/** The lines the edit removes and the lines it writes, for the small preview in the card (long ones cut). */
export function editPreview(doc: string, e: NextEdit, maxLines = 6): { old: string[]; next: string[] } {
  const cut = (l: string) => (l.length > 120 ? `${l.slice(0, 117)}...` : l);
  const old = doc.split("\n").slice(Math.max(0, e.startLine - 1), Math.max(0, e.endLine)).map(cut);
  const next = (e.text === "" ? [] : e.text.split("\n")).map(cut);
  return { old: old.slice(0, maxLines), next: next.slice(0, maxLines) };
}

/** True when a swipe from (x0,y0) to (x1,y1) is a clear downward one (dismisses the card). */
export function isSwipeDown(x0: number, y0: number, x1: number, y1: number): boolean {
  const dy = y1 - y0;
  return dy > 48 && dy > Math.abs(x1 - x0) * 1.5;
}
