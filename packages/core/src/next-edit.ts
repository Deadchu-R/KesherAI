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

/** Most recent edits (ring buffer, newest last) and diagnostics put into the prompt, and the longest one-line entry. */
export const NEXT_EDIT_HISTORY_MAX = 8;
export const NEXT_EDIT_DIAG_MAX = 10;
const ENTRY_MAX_CHARS = 200;

const oneLine = (v: string) => v.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

/** Untrusted `history` from the caller: at most the last 8 non-empty one-line strings. */
export function cleanHistory(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string").map((x) => oneLine(x).slice(0, ENTRY_MAX_CHARS)).filter(Boolean).slice(-NEXT_EDIT_HISTORY_MAX);
}

/** Untrusted `diagnostics` from the caller (LSP: `{line, message}`): at most 10 valid entries. */
export function cleanDiagnostics(v: unknown): { line: number; message: string }[] {
  if (!Array.isArray(v)) return [];
  const out: { line: number; message: string }[] = [];
  for (const d of v) {
    const { line, message } = (d ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(line) || (line as number) < 1 || typeof message !== "string") continue;
    const m = oneLine(message).slice(0, ENTRY_MAX_CHARS);
    if (m) out.push({ line: line as number, message: m });
    if (out.length >= NEXT_EDIT_DIAG_MAX) break;
  }
  return out;
}

/** What the model is asked: the numbered code, the cursor's line, and the exact JSON answer. */
export function nextEditPrompt(o: { language: string; path: string; text: string; cursorLine: number; history?: string[]; diagnostics?: { line: number; message: string }[] }): string {
  // The language and path are one-line labels: a line break in them must not become an instruction line.
  const label = oneLine;
  o = { ...o, language: label(o.language), path: label(o.path) };
  const history = cleanHistory(o.history);
  const diags = cleanDiagnostics(o.diagnostics);
  return [
    `Suggest the single most useful NEXT small edit in ${o.path || "this file"} (${o.language}) after the person's last change near line ${o.cursorLine}`,
    "(for example a caller, a test, an import or a sibling line that must follow the change).",
    `Answer with ONLY one JSON object: {"startLine":N,"endLine":M,"text":"the new text for lines N..M"} (1-based, inclusive, at most ${NEXT_EDIT_MAX_LINES} lines).`,
    'To insert before line N use endLine = N-1. Do not include the "12| " line numbers in "text". Answer {} if no edit is needed.',
    ...(history.length ? ["", "Recent edits by the person (oldest first):", ...history.map((h) => `- ${h}`)] : []),
    ...(diags.length ? ["", "Editor diagnostics:", ...diags.map((d) => `- line ${d.line}: ${d.message}`)] : []),
    "",
    editWindow(o.text, o.cursorLine).body,
  ].join("\n");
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
