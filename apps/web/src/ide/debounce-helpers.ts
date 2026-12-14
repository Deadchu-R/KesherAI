/** Pure debounce helpers for ghost diff (no Monaco dependency). */

/** Check if the character at column is a structural delimiter. */
export function isAtDelimiter(line: string, column: number): boolean {
 const ch = line[column - 1];
 return ch === ";" || ch === "{" || ch === "}" || ch === ")" || ch === "\n" || ch === undefined;
}

/** Adaptive debounce delay: 250ms after delimiters, 400ms otherwise. */
export function getDebounceDelay(line: string, column: number): number {
 return isAtDelimiter(line, column) ? 250 : 400;
}