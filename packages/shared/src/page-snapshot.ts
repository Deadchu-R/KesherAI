/**
 * `KesherPageSnapshot` — compact indented text schema and in-memory
 * uid ↔ locator/bbox lookup shared by desktop (CDP) and mobile (WebView)
 * browser grounding collectors.
 *
 * The text format mirrors Playwright's `ariaSnapshot` with stable UIDs so
 * an LLM can emit `click("e5")` instead of a full selector. The side
 * table keeps the heavy locator + bbox data out of the prompt.
 *
 * @packageDocumentation
 */

/** Axis-aligned bounding box in viewport pixels. */
export interface SnapshotBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How to find an element again when the LLM picks a uid. */
export interface SnapshotLocator {
  /** CDP backendDOMNodeId or mobile-assigned stable id. */
  backendId?: string;
  /** CSS selector that uniquely reaches the node inside its frame. */
  css?: string;
  /** XPath fallback when css is not stable. */
  xpath?: string;
  /** Frame id the node lives in; empty/undefined means main frame. */
  frameId?: string;
}

/** Per-uid record kept in memory next to the compact text. */
export interface SnapshotEntry {
  locator: SnapshotLocator;
  bbox: SnapshotBBox;
}

/** Metadata line at the top of every snapshot. */
export interface SnapshotMeta {
  url: string;
  viewportWidth: number;
  viewportHeight: number;
  scrollX: number;
  scrollY: number;
  scrollHeight: number;
}

/** A single node in the accessibility-style tree. */
export interface SnapshotNode {
  /** Role / tag name shown to the model (nav, button, textbox…). */
  role: string;
  /** Computed accessible name; empty string when none. */
  name: string;
  /** Stable uid emitted in the compact text (e.g. "e12"). */
  uid: string;
  /** Optional visible state attributes (checked, expanded, value…). */
  attrs?: Record<string, string | boolean | number>;
  /** Children in document order. */
  children?: SnapshotNode[];
}

/** Full in-memory snapshot before serialization. */
export interface KesherPageSnapshot {
  meta: SnapshotMeta;
  roots: SnapshotNode[];
  entries: Record<string, SnapshotEntry>;
}

const INDENT = "  ";

/** Format one attribute list as `key=value` pairs; booleans render as bare key or `key=false`. */
function formatAttrs(attrs: Record<string, string | boolean | number>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (v === true) parts.push(k);
    else if (v === false) parts.push(`${k}=false`);
    else if (v !== null && v !== undefined) {
      const s = String(v);
      parts.push(s.includes(",") || s.includes('"') ? `${k}=${JSON.stringify(s)}` : `${k}=${s}`);
    }
  }
  return parts.join(", ");
}

/** Serialize a single node and its descendants into indented lines. */
function serializeNode(node: SnapshotNode, depth: number, lines: string[]): void {
  const pad = INDENT.repeat(depth);
  const attrStr = node.attrs ? formatAttrs(node.attrs) : "";
  const inner = [node.uid ? `uid=${node.uid}` : "", attrStr].filter(Boolean).join(", ");
  const bracket = inner ? ` [${inner}]` : "";
  const namePart = node.name ? ` "${node.name}"` : "";
  lines.push(`${pad}- ${node.role}${namePart}${bracket}`);
  if (node.children) {
    for (const child of node.children) serializeNode(child, depth + 1, lines);
  }
}

/**
 * Render a `KesherPageSnapshot` into the compact indented text sent to
 * the model. The side table (`entries`) is intentionally excluded.
 */
export function serializeSnapshot(snapshot: KesherPageSnapshot): string {
  const m = snapshot.meta;
  const header = `[url] ${m.url} | [viewport] ${m.viewportWidth}x${m.viewportHeight} | [scroll] ${m.scrollY}/${m.scrollHeight}`;
  const lines: string[] = [header];
  for (const root of snapshot.roots) serializeNode(root, 0, lines);
  return lines.join("\n");
}

/** Build an empty snapshot with consistent defaults. */
export function makeEmptySnapshot(meta: SnapshotMeta): KesherPageSnapshot {
  return { meta, roots: [], entries: {} };
}

/** Register a node's locator + bbox and return its uid for reuse. */
export function registerSnapshotEntry(
  snapshot: KesherPageSnapshot,
  uid: string,
  entry: SnapshotEntry,
): void {
  snapshot.entries[uid] = entry;
}

/** Look up a uid's locator/bbox; returns undefined when unknown. */
export function resolveSnapshotUid(snapshot: KesherPageSnapshot, uid: string): SnapshotEntry | undefined {
  return snapshot.entries[uid];
}

/** Reverse lookup: find the first uid whose locator matches the given css+frame pair. */
export function findUidByLocator(
  snapshot: KesherPageSnapshot,
  css: string,
  frameId?: string,
): string | undefined {
  for (const [uid, entry] of Object.entries(snapshot.entries)) {
    if (entry.locator.css === css && (entry.locator.frameId ?? "") === (frameId ?? "")) return uid;
  }
  return undefined;
}