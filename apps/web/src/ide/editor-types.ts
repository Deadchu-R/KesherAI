/** A compiler problem to mark in the code (from Unity or Unreal). */
export interface CodeProblem { line: number; column: number; code: string; message: string; severity: "error" | "warning" }

/** What every code editor of KesherAI takes. */
export interface EditorProps {
  path: string;
  value: string;
  onChange: (v: string) => void;
  /** Monaco's language id; by default from the path. */
  language?: string;
  problems?: CodeProblem[];
  projectTypes?: string[];
  onSave?: () => void;
  readOnly?: boolean;
  minimap?: boolean;
  className?: string;
  /** The file's full path on the computer: shows "open in your editor" at the cursor's line. */
  fullPath?: string;
  /** Move the cursor to this line and show it (a new `n` moves again to the same line): outline and go-to-definition. */
  jump?: { line: number; n: number };
  /** Shows "Go to definition" in the toolbar; called with the word at the cursor. */
  onDefinition?: (word: string) => void;
  /** A language server for this file (Rider-like help): its WebSocket, the project folder and the file's full path. */
  lsp?: { url: string; root: string; file: string; onStatus?: (s: string) => void };
  /** The suggested next edit to show as a ghost change in place (desktop only): removed lines struck through, added lines faint. */
  ghost?: { doc: string; edit: import("./next-edit").NextEdit } | null;
  /** Accept the ghost change (Tab) or dismiss it (Escape). */
  onGhost?: (accept: boolean) => void;
}

/** What the toolbar asks of the editor engine (VS Code's or the touch one). */
export interface EditorHandle {
  /** Opens the suggestion list at the cursor. */
  suggest: () => void;
  /** Inserts text at the cursor (a tab, or the AI's continuation). */
  insert: (text: string) => void;
  undo: () => void;
  redo: () => void;
  /** The text before and after the cursor. */
  around: () => { prefix: string; suffix: string };
  focus: () => void;
  /** The cursor's line (1-based), for opening the file there in another editor. */
  line: () => number;
  /** Moves the cursor to a line (1-based) and scrolls it into the middle. */
  goTo: (line: number) => void;
  /** Shows a ghost change in place (desktop): removed lines struck through, added lines faint below them. */
  showGhost: (g: { doc: string; edit: import("./next-edit").NextEdit } | null) => void;
}
