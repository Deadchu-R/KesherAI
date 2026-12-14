/**
 * Next-edit suggestions in the code editor: the model sees the numbered lines around the cursor and proposes one
 * small edit (replace lines A..B with new text), which the editor shows as a card (a bottom sheet on a phone) with
 * Apply / Dismiss. The model only proposes; the person applies. Pure helpers (no I/O) so they are easy to test.
 */

/** One proposed edit: lines `startLine`..`endLine` (1-based, inclusive) become `text`. `endLine = startLine - 1` inserts before `startLine`. */
export interface NextEdit {
  startLine: number;
  endLine: number;
  text: string;
}

/** Most lines one suggestion may replace or write, and its longest text: a small edit, never a rewrite of the file. */
export const NEXT_EDIT_MAX_LINES = 40;
export const NEXT_EDIT_MAX_CHARS = 3000;
/** Lines of context sent to the model on each side of the cursor. */
export const NEXT_EDIT_WINDOW = 60;

/**
 * The numbered window of the file the model reads (`12| code`), so it can name lines exactly.
 *
 * @param text - The whole file.
 * @param cursorLine - The cursor's line (1-based).
 * @returns The window's text and the first line number in it.
 */
export function editWindow(text: string, cursorLine: number): { body: string; first: number } {
  const lines = text.split("\n");
  const first = Math.max(1, Math.min(cursorLine, lines.length) - NEXT_EDIT_WINDOW);
  const last = Math.min(lines.length, Math.max(1, cursorLine) + NEXT_EDIT_WINDOW);
  return { body: lines.slice(first - 1, last).map((l, i) => `${first + i}| ${l}`).join("\n"), first };
}

/** What the model is asked: the numbered code, the cursor's line, and the exact JSON answer. */
export function nextEditPrompt(o: { language: string; path: string; text: string; cursorLine: number }): string {
  // The language and path are one-line labels: a line break in them must not become an instruction line.
  const label = (v: string) => v.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();
  o = { ...o, language: label(o.language), path: label(o.path) };
  return [
    `Suggest the single most useful NEXT small edit in ${o.path || "this file"} (${o.language}) after the person's last change near line ${o.cursorLine}`,
    "(for example a caller, a test, an import or a sibling line that must follow the change).",
    `Answer with ONLY one JSON object: {"startLine":N,"endLine":M,"text":"the new text for lines N..M"} (1-based, inclusive, at most ${NEXT_EDIT_MAX_LINES} lines).`,
    'To insert before line N use endLine = N-1. Do not include the "12| " line numbers in "text". Answer {} if no edit is needed.',
    "",
    editWindow(o.text, o.cursorLine).body,
  ].join("\n");
}

/**
 * What the model is asked when the person taps Why on a shown suggestion: the same numbered window,
 * the edit itself, and a short explanation request.
 *
 * @param o - The file's text and path, and the edit to explain.
 */
export function nextEditExplainPrompt(o: { path: string; text: string; edit: NextEdit }): string {
  const { s, e } = { s: o.edit.startLine, e: o.edit.endLine };
  const range = e >= s ? `lines ${s}..${e}` : `an insertion before line ${s}`;
  return [
    `In ${o.path || "this file"}, the model suggested replacing ${range} with:\n---\n${o.edit.text}\n---`,
    "Explain in 1-3 short sentences why this edit is suggested, in the same language the file's comments use. Answer with ONLY JSON: {\"why\":\"...\"}",
    "",
    editWindow(o.text, Math.max(1, s)).body,
  ].join("\n");
}

/**
 * The model's explanation from a Why answer, or null: tolerant of fences and thinking text.
 *
 * @param answer - The model's raw text.
 */
export function parseNextEditWhy(answer: string): string | null {
  const t = answer.replace(/<think>[\s\S]*?<\/think>/g, "");
  const m = /\{[\s\S]*\}/.exec(t);
  if (!m) return null;
  try {
    const why = (JSON.parse(m[0]) as Record<string, unknown>).why;
    return typeof why === "string" && why.trim() ? why.trim().slice(0, 1000) : null;
  } catch {
    return null;
  }
}

/**
 * The model's answer as a safe edit for `doc`, or null when there is none: tolerant of fences and thinking text,
 * strict about the range (inside the file, small), the size, and that the edit changes something.
 *
 * @param answer - The model's raw text.
 * @param doc - The file's text the line numbers refer to.
 */
export function parseNextEdit(answer: string, doc: string): NextEdit | null {
  const t = answer.replace(/<think>[\s\S]*?<\/think>/g, "");
  const m = /\{[\s\S]*\}/.exec(t);
  if (!m) return null;
  let o: unknown;
  try {
    o = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const { startLine, endLine, text } = o as Record<string, unknown>;
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || typeof text !== "string") return null;
  const s = startLine as number;
  const e = endLine as number;
  const lines = doc.split("\n");
  if (s < 1 || s > lines.length + 1 || e < s - 1 || e > lines.length) return null;
  if (e - s + 1 > NEXT_EDIT_MAX_LINES || text.length > NEXT_EDIT_MAX_CHARS) return null;
  // A model that copies the "12| " numbers into its text (on every line): remove them.
  const rows = text.replace(/\r/g, "").split("\n");
  const numbered = rows.some((l) => l.trim()) && rows.every((l) => !l.trim() || /^\d+\| ?/.test(l));
  const clean = (numbered ? rows.map((l) => l.replace(/^\d+\| ?/, "")) : rows).join("\n");
  const body = clean.replace(/\n+$/, "");
  if (body.split("\n").length > NEXT_EDIT_MAX_LINES) return null;
  if (e >= s && lines.slice(s - 1, e).join("\n") === body) return null;
  if (e < s && !body) return null;
  return { startLine: s, endLine: e, text: body };
}
