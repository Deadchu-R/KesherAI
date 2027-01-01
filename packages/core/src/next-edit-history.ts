/**
 * Edit history for next-edit suggestions: the last few edits the person made, kept as a small ring and
 * turned into a short numbered block for the prompt, plus a real "Why" for a suggestion. Pure helpers
 * (no I/O), like `next-edit.ts`; nothing here is wired into the editor yet.
 */

import { NEXT_EDIT_WINDOW } from "./next-edit.js";

/** How many past edits the ring keeps by default. */
export const NEXT_EDIT_HISTORY_MAX = 8;
/** Default size limit (characters) for the history block sent to the model. */
export const NEXT_EDIT_HISTORY_MAX_CHARS = 1200;

/** One edit the person made: the file, the 1-based inclusive line range, the text before and after, and when. */
export interface EditHistoryEntry {
  /** The file's path, as shown in the editor. */
  path: string;
  /** First line of the replaced range (1-based, inclusive). */
  startLine: number;
  /** Last line of the replaced range (1-based, inclusive); `startLine - 1` for a pure insertion. */
  endLine: number;
  /** The text that was there before the edit. */
  before: string;
  /** The text that is there now. */
  after: string;
  /** When the edit was made, as epoch milliseconds. */
  at: number;
}

/**
 * Add an edit to the ring, keeping only the last `capacity` edits (the oldest drop off).
 * Pure: the input array is not changed; a new array (oldest first) is returned.
 *
 * @param history - The ring so far, oldest first.
 * @param entry - The edit the person just made.
 * @param capacity - How many edits to keep; defaults to {@link NEXT_EDIT_HISTORY_MAX}.
 * @returns The new ring, oldest first.
 */
export function addEdit(history: readonly EditHistoryEntry[], entry: EditHistoryEntry, capacity: number = NEXT_EDIT_HISTORY_MAX): EditHistoryEntry[] {
  const cap = Math.max(1, Math.floor(capacity) || 1);
  const next = [...history, entry];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** One line of the history block: `path:12-14 — before → after`, each side cut to one short line. */
function historyLine(entry: EditHistoryEntry): string {
  const range = entry.startLine === entry.endLine ? `${entry.startLine}` : entry.endLine >= entry.startLine ? `${entry.startLine}-${entry.endLine}` : `${entry.startLine}`;
  const oneLine = (s: string) => {
    const flat = s.replace(/\s+/g, " ").trim();
    return flat.length > 60 ? `${flat.slice(0, 57)}…` : flat;
  };
  const before = oneLine(entry.before);
  const after = oneLine(entry.after);
  const change = before && after ? `${before} → ${after}` : after || before || "(no text)";
  return `${entry.path}:${range} — ${change}`;
}

/**
 * The history as a short numbered block for the prompt, newest first, cut to `maxChars`.
 * Entries are dropped from the oldest end until the block fits; a single line that is still too
 * long is cut with an ellipsis. Returns "" when there is no history.
 *
 * @param history - The ring, oldest first (as {@link addEdit} returns it).
 * @param maxChars - The size limit for the whole block; defaults to {@link NEXT_EDIT_HISTORY_MAX_CHARS}.
 * @returns The numbered block, or "" when empty.
 */
export function editHistoryBlock(history: readonly EditHistoryEntry[], maxChars: number = NEXT_EDIT_HISTORY_MAX_CHARS): string {
  if (history.length === 0) return "";
  const limit = Math.max(1, Math.floor(maxChars) || 1);
  const lines = [...history].reverse().map((e, i) => `${i + 1}. ${historyLine(e)}`);
  while (lines.length > 1 && lines.join("\n").length > limit) lines.pop();
  const block = lines.join("\n");
  return block.length > limit ? `${block.slice(0, limit - 1)}…` : block;
}

/**
 * Parse the model's optional one-line `why:` from its reply and check it names something real:
 * a line in the numbered window around the cursor, or an edit in the history (its file, or a
 * line range it touched). Returns the why text, or null when there is no `why:` line, it is
 * empty, or it names nothing checkable.
 *
 * @param answer - The model's raw reply.
 * @param window - The numbered window the model saw: first and last line numbers (1-based).
 * @param history - The ring of past edits, oldest first.
 * @returns The one-line why, or null.
 */
export function parseWhy(answer: string, window: { first: number; last: number }, history: readonly EditHistoryEntry[]): string | null {
  const m = /^why:\s*(.+)$/im.exec(answer);
  if (!m) return null;
  const why = (m[1] ?? "").replace(/\s+/g, " ").trim();
  if (!why) return null;
  // A line reference inside the window, e.g. "line 12" or "lines 12-14".
  for (const ref of why.matchAll(/\blines?\s+(\d+)(?:\s*[-–]\s*(\d+))?/gi)) {
    const a = Number(ref[1] ?? "");
    const b = ref[2] === undefined ? a : Number(ref[2]);
    if (a >= window.first && a <= window.last && b >= window.first && b <= window.last) return why;
  }
  // A past edit: its file named, or its exact line range written as "12-14".
  for (const entry of history) {
    if (entry.path && why.includes(entry.path)) return why;
    if (entry.endLine >= entry.startLine && new RegExp(`\\b${entry.startLine}-${entry.endLine}\\b`).test(why)) return why;
  }
  return null;
}

/** The window's first/last line numbers for {@link parseWhy}, from the cursor line. */
export function nextEditWindowRange(cursorLine: number, lineCount: number): { first: number; last: number } {
  const first = Math.max(1, Math.min(cursorLine, lineCount) - NEXT_EDIT_WINDOW);
  const last = Math.min(lineCount, Math.max(1, cursorLine) + NEXT_EDIT_WINDOW);
  return { first, last };
}
