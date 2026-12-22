/**
 * Unified grounding IR for desktop (CDP) and mobile (WKWebView / Android WebView)
 * browser snapshots. The format matches the research spec in
 * docs/research/gemini/gemini-2026-12-01-research-topic-2-built-in-brow-2.md.
 */

export interface KesherSnapshotMeta {
  url: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; height: number };
}

export interface KesherSnapshotNode {
  /** Stable per-run identifier used by the LLM (`e1`, `e2`…). */
  uid: string;
  /** ARIA / HTML role or tag name (e.g. `button`, `link`, `textbox`). */
  role: string;
  /** Computed accessible name (aria-label, labelledby, alt, title, text). */
  name: string;
  /** Optional value for form controls. */
  value?: string;
  /** Boolean states that matter for interaction. */
  checked?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  /** Whether the node is fully visible inside the current viewport. */
  visible: boolean;
  /** Bounding client rect relative to the viewport. */
  bbox: [number, number, number, number];
  children: KesherSnapshotNode[];
}

export interface KesherPageSnapshot {
  meta: KesherSnapshotMeta;
  tree: KesherSnapshotNode[];
}