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

/** The ghost change of a suggested edit: which lines are struck through and which lines are shown faint below them. */
export interface GhostChange {
  /** The lines the edit replaces (1-based, inclusive), or null for a pure insert. */
  removed: { startLine: number; endLine: number } | null;
  /** The lines the edit writes, in order (empty for a pure deletion). */
  added: string[];
}

/**
 * The ghost change of a suggested edit, for showing it in place in the code editor: the lines it removes
 * (struck through) and the lines it adds (faint, below them). Null when the edit no longer fits the text.
 *
 * @param doc - The current text.
 * @param e - The edit.
 * @returns The removed range and the added lines, or null when the edit does not fit.
 */
export function ghostChange(doc: string, e: NextEdit): GhostChange | null {
  const lines = doc.split("\n");
  if (e.startLine < 1 || e.startLine > lines.length + 1 || e.endLine < e.startLine - 1 || e.endLine > lines.length) return null;
  const removed = e.endLine >= e.startLine ? { startLine: e.startLine, endLine: e.endLine } : null;
  const added = e.text === "" && e.endLine >= e.startLine ? [] : e.text.split("\n");
  return { removed, added };
}

/** True when a swipe from (x0,y0) to (x1,y1) is a clear downward one (dismisses the card). */
export function isSwipeDown(x0: number, y0: number, x1: number, y1: number): boolean {
  const dy = y1 - y0;
  return dy > 48 && dy > Math.abs(x1 - x0) * 1.5;
}
