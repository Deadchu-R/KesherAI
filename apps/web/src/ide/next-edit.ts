/**
 * Helpers of the "next edit" card in the code editor (a bottom sheet on a phone): apply an edit to the text and
 * show what it changes. Pure, so they are tested without the page. The edit shape matches
 * `packages/core/src/next-edit.ts` (lines `startLine`..`endLine`, 1-based inclusive, become `text`;
 * `endLine = startLine - 1` inserts before `startLine`).
 */

/** One suggested edit from `/api/code/next-edit`; `why` is the model's own one-sentence reason for it, when it sent one. */
export interface NextEdit {
  startLine: number;
  endLine: number;
  text: string;
  why?: string;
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

/**
 * What the "Why" button shows under a suggested edit: the model's own reason when it sent one (one short line, cut
 * to 300 characters), otherwise a local sentence in the interface language that says what such an edit follows from.
 *
 * @param e - The suggested edit, whose line range says what it touches.
 * @param why - The model's reason, when the answer carried one.
 * @param L - The interface's Hebrew/English chooser.
 * @returns The explanation to show.
 */
export function editWhy(e: NextEdit, why: string | undefined, L: (he: string, en: string) => string): string {
  const w = (why ?? "").replace(/\s+/g, " ").trim();
  if (w) return w.slice(0, 300);
  const range = e.startLine === e.endLine ? String(e.startLine) : `${e.startLine}–${e.endLine}`;
  return L(
    `המודל מציע לעדכן את השורות ${range} אחרי השינוי האחרון שלך בסביבה: קורא, טסט, ייבוא או שורה סמוכה שצריכות להתאים.`,
    `The model proposes updating lines ${range} after your recent change nearby: a caller, a test, an import or a sibling line that should follow it.`,
  );
}
