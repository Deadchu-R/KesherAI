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

/**
 * Wait before asking for a next edit: 250 ms after a delimiter, 400 ms after anything else.
 *
 * @param lastChar - The character just typed.
 */
export function ghostDelay(lastChar: string): number {
  return /[;{}()[\],.:]|\s/.test(lastChar) ? 250 : 400;
}

/** A text change in Monaco terms (1-based line and column, end exclusive). */
export interface GhostRange { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string }

/**
 * The one text change that equals the edit, so applying it is a single undo step.
 *
 * @param doc - The current text.
 * @param e - The edit.
 * @returns The change, or null when the edit does not fit the text.
 */
export function ghostRange(doc: string, e: NextEdit): GhostRange | null {
  if (applyNextEdit(doc, e) === null) return null;
  const lines = doc.split("\n");
  const n = lines.length;
  const body = e.text;
  const end = (l: number) => (lines[l - 1] ?? "").length + 1;
  if (e.endLine < e.startLine) {
    // Insert before startLine (or after the last line).
    if (e.startLine > n) return { startLine: n, startColumn: end(n), endLine: n, endColumn: end(n), text: `\n${body}` };
    return { startLine: e.startLine, startColumn: 1, endLine: e.startLine, endColumn: 1, text: `${body}\n` };
  }
  if (body === "") {
    // Delete whole lines with their line break.
    if (e.endLine < n) return { startLine: e.startLine, startColumn: 1, endLine: e.endLine + 1, endColumn: 1, text: "" };
    if (e.startLine > 1) return { startLine: e.startLine - 1, startColumn: end(e.startLine - 1), endLine: n, endColumn: end(n), text: "" };
    return { startLine: 1, startColumn: 1, endLine: n, endColumn: end(n), text: "" };
  }
  return { startLine: e.startLine, startColumn: 1, endLine: e.endLine, endColumn: end(e.endLine), text: body };
}

/** True when a swipe from (x0,y0) to (x1,y1) is a clear downward one (dismisses the card). */
export function isSwipeDown(x0: number, y0: number, x1: number, y1: number): boolean {
  const dy = y1 - y0;
  return dy > 48 && dy > Math.abs(x1 - x0) * 1.5;
}
