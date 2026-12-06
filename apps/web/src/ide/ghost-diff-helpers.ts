import * as monaco from "monaco-editor";

/** Check if the cursor is at a delimiter (structural boundary). */
export function isAtDelimiter(model: monaco.editor.ITextModel, pos: monaco.Position): boolean {
 const line = model.getLineContent(pos.lineNumber);
 const ch = line[pos.column - 1];
 return ch === ";" || ch === "{" || ch === "}" || ch === ")" || ch === "\n" || ch === undefined;
}

/** Adaptive debounce delay: 250ms after delimiters, 400ms otherwise. */
export function getDebounceDelay(model: monaco.editor.ITextModel, pos: monaco.Position): number {
 return isAtDelimiter(model, pos) ? 250 : 400;
}