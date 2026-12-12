/**
 * Local-first router for workspace-aware tasks.
 *
 * The acceptance asks for a router that "delegates summarization/indexing
 * tasks to KesherAI's local model before escalating complex reasoning to
 * cloud models". This module is that policy: given a task description it
 * returns whether the local model should handle it alone, or whether it
 * should be escalated. It is intentionally small and synchronous so it can
 * be called from the existing model-router hot path without adding latency.
 */

/** Tasks the local model handles without escalation. */
export const LOCAL_FIRST_KINDS = [
  "index",
  "symbol-search",
  "code-slice",
  "summarize-file",
  "list-imports",
  "workspace-graph",
  "rename-preview",
] as const;

/** A kind of task the router recognises. */
export type LocalFirstKind = (typeof LOCAL_FIRST_KINDS)[number];

/** What the router decided. */
export interface LocalFirstDecision {
  /** True when the local model should handle the task itself. */
  useLocal: boolean;
  /** Matched kind, if any. */
  kind?: LocalFirstKind;
  /** Short reason for logging / the reply's reason line. */
  why: string;
}

const KIND_WORDS: Record<LocalFirstKind, RegExp> = {
  index: /\b(?:index|reindex|scan)\b/i,
  "symbol-search": /\b(?:find\s+symbol|symbol\s+search|go\s+to\s+(?:definition|reference)|lookup)\b/i,
  "code-slice": /\b(?:code\s*slice|slice\b.*\bcode|query_code_slice)\b/i,
  "summarize-file": /\b(?:summarize|summary)\b.*\bfile\b|\bfile\b.*\b(?:summarize|summary)\b/i,
  "list-imports": /\b(?:list|show|find)\b.*\bimports?\b|\bimports?\b.*\b(?:list|show|find)\b/i,
  "workspace-graph": /\bworkspace\b.*\bgraph\b|\bgraph\b.*\bworkspace\b/i,
  "rename-preview": /\brename\b.*\bpreview\b|\bpreview\b.*\brename\b/i,
};

/**
 * Decides whether a task should stay on the local model.
 *
 * @param text - Free-form task description (the user message or handoff note).
 * @param localReady - Whether a local model is currently loaded and usable.
 */
export function decideLocalFirst(text: string, localReady: boolean): LocalFirstDecision {
  if (!localReady) return { useLocal: false, why: "no local model loaded" };
  const t = text ?? "";
  for (const kind of LOCAL_FIRST_KINDS) {
    if (KIND_WORDS[kind].test(t)) {
      return { useLocal: true, kind, why: `local-first: ${kind}` };
    }
  }
  return { useLocal: false, why: "no local-first signal" };
}

/**
 * Returns true when the task looks like something the workspace indexer can
 * answer without any model at all (pure symbol lookup). Used by the tool
 * runner to skip the model entirely.
 */
export function isIndexOnlyTask(text: string): boolean {
  const d = decideLocalFirst(text, true);
  return d.kind === "symbol-search" || d.kind === "code-slice" || d.kind === "list-imports";
}