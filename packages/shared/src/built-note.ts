/**
 * The optional note of "already built" (a task-inbox task whose feature is found in the code ends as done without a
 * run). Its own small file so the hub page can use it without the rest of the inbox types.
 */

/** The longest note "already built" keeps (a commit hash, a file path or a short line). */
export const BUILT_NOTE_MAX = 200;

/**
 * Cleans the optional note of "already built": one line of plain text (control characters and line breaks become
 * spaces), trimmed and cut to {@link BUILT_NOTE_MAX}.
 *
 * @param input - What the user or the connector sent.
 * @returns The note, or undefined when there is none.
 */
export function cleanBuiltNote(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const s = input.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, BUILT_NOTE_MAX).trim();
  return s || undefined;
}
