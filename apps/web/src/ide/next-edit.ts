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
 * How the edit shows as a ghost diff inside the editor: the lines it removes (struck through) and the lines it
 * writes (shown below `afterLine` without being in the text yet).
 *
 * @param e - The edit.
 * @returns `removed` as a 1-based inclusive line span (null when nothing is removed), `afterLine` (0 = above line 1)
 * and the `added` lines.
 */
export function ghostPlan(e: NextEdit): { removed: { from: number; to: number } | null; afterLine: number; added: string[] } {
  const removes = e.endLine >= e.startLine;
  return {
    removed: removes ? { from: e.startLine, to: e.endLine } : null,
    afterLine: removes ? e.endLine : e.startLine - 1,
    added: e.text === "" && removes ? [] : e.text.split("\n"),
  };
}

/**
 * The one text range (1-based lines and columns) and text that make the edit, so the editor applies it as a single
 * step on its undo stack. Applying it to `doc` gives the same text as `applyNextEdit`.
 *
 * @param doc - The current text.
 * @param e - The edit.
 * @returns The range and text, or null when the edit no longer fits the text.
 */
export function editRange(doc: string, e: NextEdit): { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string } | null {
  const lines = doc.split("\n");
  const n = lines.length;
  if (e.startLine < 1 || e.startLine > n + 1 || e.endLine < e.startLine - 1 || e.endLine > n) return null;
  const insert = e.text === "" && e.endLine >= e.startLine ? [] : e.text.split("\n");
  const end = (l: number) => (lines[l - 1] ?? "").length + 1;
  // Lines after the edit stay: replace up to the start of the next line.
  if (e.endLine < n) return { startLine: e.startLine, startColumn: 1, endLine: e.endLine + 1, endColumn: 1, text: insert.length ? `${insert.join("\n")}\n` : "" };
  // The edit reaches the end of the text.
  if (e.endLine >= e.startLine) {
    if (insert.length) return { startLine: e.startLine, startColumn: 1, endLine: n, endColumn: end(n), text: insert.join("\n") };
    if (e.startLine === 1) return { startLine: 1, startColumn: 1, endLine: n, endColumn: end(n), text: "" };
    return { startLine: e.startLine - 1, startColumn: end(e.startLine - 1), endLine: n, endColumn: end(n), text: "" };
  }
  // An insert after the last line.
  return { startLine: n, startColumn: end(n), endLine: n, endColumn: end(n), text: `\n${insert.join("\n")}` };
}

/** True when a swipe from (x0,y0) to (x1,y1) is a clear downward one (dismisses the card). */
export function isSwipeDown(x0: number, y0: number, x1: number, y1: number): boolean {
  const dy = y1 - y0;
  return dy > 48 && dy > Math.abs(x1 - x0) * 1.5;
}
