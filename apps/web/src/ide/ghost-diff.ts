import * as monaco from "monaco-editor";
import { t } from "../i18n";
import { getDebounceDelay } from "./ghost-diff-helpers";

/** A ghost diff suggestion returned by the next-edit API. */
export interface GhostDiffSuggestion {
 /** The file path this suggestion targets (may differ from current file). */
 path?: string;
 /** Start line of the region to replace (1-based). */
 startLine: number;
 /** End line of the region to replace (1-based, inclusive). */
 endLine: number;
 /** The text that should replace the region (may be empty for deletion). */
 newText: string;
}

interface ActiveDiff {
 decorations: monaco.editor.IEditorDecorationsCollection;
 viewZoneId: string | null;
 suggestion: GhostDiffSuggestion;
}

let activeDiff: ActiveDiff | null = null;
let lastDismissTime = 0;
const DISMISS_COOLDOWN = 1500; // ms after Esc before showing again

/** Clear any active ghost diff without applying it. */
export function dismissGhostDiff(editor: monaco.editor.IStandaloneCodeEditor): void {
 if (!activeDiff) return;
 editor.changeViewZones((accessor) => {
 if (activeDiff && activeDiff.viewZoneId) accessor.removeZone(activeDiff.viewZoneId);
 });
 activeDiff.decorations.clear();
 activeDiff = null;
 lastDismissTime = Date.now();
}

/** Apply the active ghost diff atomically (one undo step). */
export function acceptGhostDiff(editor: monaco.editor.IStandaloneCodeEditor): void {
 if (!activeDiff) return;
 const { suggestion } = activeDiff;
 const model = editor.getModel();
 if (!model) return;
 const range = new monaco.Range(
 suggestion.startLine,
 1,
 Math.min(suggestion.endLine, model.getLineCount()),
 model.getLineMaxColumn(Math.min(suggestion.endLine, model.getLineCount()))
 );
 editor.executeEdits("ghost-diff", [{ range, text: suggestion.newText }]);
 dismissGhostDiff(editor);
}

/** Show a ghost diff in the editor. */
export function showGhostDiff(
 editor: monaco.editor.IStandaloneCodeEditor,
 suggestion: GhostDiffSuggestion
): void {
 // Dismiss cooldown check
 if (Date.now() - lastDismissTime < DISMISS_COOLDOWN) return;

 // Dismiss any existing diff first
 if (activeDiff) dismissGhostDiff(editor);

 const model = editor.getModel();
 if (!model) return;

 const endLine = Math.min(suggestion.endLine, model.getLineCount());
 const startLine = Math.max(1, suggestion.startLine);

 // Create decorations for the deleted/replaced region
 const decorations = editor.createDecorationsCollection([
 {
 range: new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine)),
 options: {
 isWholeLine: true,
 className: "kesher-ghost-delete",
 inlineClassName: "kesher-ghost-delete-inline",
 linesDecorationsClassName: "kesher-ghost-gutter-delete",
 },
 },
 ]);

 // Create viewZone for added lines
 let viewZoneId: string | null = null;
 if (suggestion.newText) {
 const lines = suggestion.newText.split("\n").length;
 const domNode = document.createElement("div");
 domNode.className = "kesher-ghost-insert-zone";
 domNode.innerHTML = renderHighlightedLines(suggestion.newText, model.getLanguageId());

 // Add badge
 const badge = document.createElement("div");
 badge.className = "kesher-ghost-badge";
 badge.textContent = t("ghostDiffBadge");
 domNode.appendChild(badge);

 editor.changeViewZones((accessor) => {
 viewZoneId = accessor.addZone({
 afterLineNumber: endLine,
 heightInLines: lines + 0.8,
 domNode,
 suppressMouseDown: false,
 });
 });
 }

 activeDiff = { decorations, viewZoneId, suggestion };
}

/** Render code lines with basic syntax highlighting for the ghost diff zone. */
function renderHighlightedLines(text: string, _language: string): string {
 const lines = text.split("\n");
 return lines
 .map(
 (line) =>
 `<div class="kesher-ghost-line"><span class="kesher-ghost-plus">+</span> <code>${escapeHtml(line)}</code></div>`
 )
 .join("");
}

function escapeHtml(s: string): string {
 return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export { getDebounceDelay };

/** Register Tab/Esc keybindings for ghost diff acceptance/dismissal. */
export function registerGhostDiffKeys(editor: monaco.editor.IStandaloneCodeEditor): void {
 editor.addCommand(monaco.KeyCode.Tab, () => {
 if (activeDiff) {
 acceptGhostDiff(editor);
 }
 });
 editor.addCommand(monaco.KeyCode.Escape, () => {
 if (activeDiff) {
 dismissGhostDiff(editor);
 }
 });
}

/** Get the currently active ghost diff suggestion, if any. */
export function getActiveGhostDiff(): GhostDiffSuggestion | null {
 return activeDiff?.suggestion ?? null;
}