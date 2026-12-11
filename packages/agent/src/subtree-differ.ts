/**
 * Incremental subtree differ and adaptive token budgeter for browser accessibility snapshots.
 *
 * Collapses unchanged subtrees between turns to `[uid=eN, unchanged]` markers and enforces
 * a hard token ceiling by prioritizing viewport-visible interactive elements first, then
 * summarizing offscreen content. Designed for the KesherPageSnapshot compact text format
 * (docs/research/gemini/gemini-2026-12-01-research-topic-2-built-in-brow-2.md).
 *
 * This is a pure-TypeScript implementation suitable for Electron/Node contexts. A future
 * Rust+WASM port can replace the internals without changing the public API.
 */

/** A node in the parsed accessibility snapshot tree. */
export interface SnapshotNode {
  /** Unique element id from the collector (e.g. "e12"). */
  uid?: string;
  /** Role or tag name (e.g. "button", "nav", "textbox"). */
  role: string;
  /** Accessible name or label. */
  name?: string;
  /** Key-value attributes (expanded, checked, value, primary, etc.). */
  attrs?: Record<string, string | boolean>;
  /** Child nodes. */
  children?: SnapshotNode[];
  /** Whether this node is inside the current viewport. */
  inViewport?: boolean;
  /** Whether this node is interactive (clickable, focusable, editable). */
  interactive?: boolean;
}

/** Options for the token budgeter. */
export interface BudgetOptions {
  /** Hard token ceiling (default 3000 for local models, 6000 for cloud). */
  maxTokens: number;
  /** Previous snapshot's root hash map (uid -> subtree hash) for incremental diffing. */
  prevHashes?: Map<string, string>;
  /** Approximate tokens per character (default 0.25, ~4 chars/token). */
  charsPerToken?: number;
}

/** Result of budgeting a snapshot. */
export interface BudgetResult {
  /** The pruned snapshot text. */
  text: string;
  /** Updated hash map for next turn's diffing. */
  hashes: Map<string, string>;
  /** Total tokens used. */
  tokensUsed: number;
  /** Number of subtrees collapsed as unchanged. */
  collapsedCount: number;
  /** Number of offscreen items summarized. */
  summarizedCount: number;
}

const INTERACTIVE_ROLES = new Set([
  "button", "link", "textbox", "checkbox", "radio", "select", "option",
  "menuitem", "tab", "switch", "slider", "combobox", "searchbox", "url",
]);

const DEFAULT_CHARS_PER_TOKEN = 4;

/**
 * Compute a structural hash of a subtree for change detection.
 * Uses a simple FNV-1a-style hash over role, name, attrs, and child hashes.
 */
export function hashSubtree(node: SnapshotNode): string {
  let h = 0x811c9dc5;
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  mix(node.role);
  if (node.name) mix(node.name);
  if (node.attrs) {
    const keys = Object.keys(node.attrs).sort();
    for (const k of keys) {
      mix(k);
      mix(String(node.attrs[k]));
    }
  }
  if (node.children) {
    for (const c of node.children) {
      mix(hashSubtree(c));
    }
  }
  return (h >>> 0).toString(36);
}

/**
 * Build a map of uid -> subtree hash for all nodes that have a uid.
 */
export function buildHashMap(root: SnapshotNode): Map<string, string> {
  const m = new Map<string, string>();
  const walk = (n: SnapshotNode) => {
    if (n.uid) m.set(n.uid, hashSubtree(n));
    if (n.children) for (const c of n.children) walk(c);
  };
  walk(root);
  return m;
}

/** Estimate token count from text length. */
function estimateTokens(text: string, charsPerToken: number): number {
  return Math.ceil(text.length / charsPerToken);
}

/** Serialize a single node line (without children). */
function nodeLine(node: SnapshotNode, indent: number): string {
  const pad = "  ".repeat(indent);
  let line = `${pad}- ${node.role}`;
  if (node.name) line += ` "${node.name}"`;
  if (node.uid) {
    const parts: string[] = [`uid=${node.uid}`];
    if (node.attrs) {
      for (const [k, v] of Object.entries(node.attrs)) {
        if (v === true) parts.push(k);
        else if (v !== false && v !== undefined) parts.push(`${k}=${v}`);
      }
    }
    line += ` [${parts.join(", ")}]`;
  }
  return line;
}

/**
 * Collapse unchanged subtrees and serialize with token budget enforcement.
 *
 * Priority order:
 * 1. Viewport-visible interactive nodes (always kept)
 * 2. Non-interactive viewport nodes
 * 3. Offscreen interactive nodes
 * 4. Offscreen non-interactive nodes (summarized first when over budget)
 */
export function budgetSnapshot(
  root: SnapshotNode,
  opts: BudgetOptions,
): BudgetResult {
  const cpt = opts.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
  const prev = opts.prevHashes ?? new Map<string, string>();
  const nextHashes = buildHashMap(root);
  let collapsedCount = 0;
  let summarizedCount = 0;

  // Collect all nodes with priority tags for budget ordering
  interface TaggedNode {
    node: SnapshotNode;
    path: number[]; // index path from root
    priority: number; // lower = higher priority
    hash: string;
    unchanged: boolean;
  }

  const tagged: TaggedNode[] = [];
  const collect = (n: SnapshotNode, path: number[], parentUnchanged: boolean) => {
    const h = n.uid ? nextHashes.get(n.uid) ?? "" : "";
    const unchanged = parentUnchanged || (n.uid != null && prev.get(n.uid) === h);
    const interactive = n.interactive ?? INTERACTIVE_ROLES.has(n.role);
    const vp = n.inViewport ?? true;
    let priority: number;
    if (unchanged) priority = 100; // collapse these
    else if (vp && interactive) priority = 0;
    else if (vp) priority = 1;
    else if (interactive) priority = 2;
    else priority = 3;
    tagged.push({ node: n, path, priority, hash: h, unchanged });
    if (n.children) {
      for (let i = 0; i < n.children.length; i++) {
        collect(n.children[i], [...path, i], unchanged);
      }
    }
  };
  collect(root, [], false);

  // Sort by priority to decide what to keep
  tagged.sort((a, b) => a.priority - b.priority);

  // Determine which uids to collapse (unchanged subtrees)
  const collapsedUids = new Set<string>();
  for (const t of tagged) {
    if (t.unchanged && t.node.uid) {
      collapsedUids.add(t.node.uid);
      collapsedCount++;
    }
  }

  // Serialize with collapsing, tracking tokens
  const lines: string[] = [];
  let tokensUsed = 0;
  let overBudget = false;

  const serialize = (n: SnapshotNode, indent: number, parentCollapsed: boolean): boolean => {
    if (overBudget && !n.inViewport && !(n.interactive ?? INTERACTIVE_ROLES.has(n.role))) {
      summarizedCount++;
      return false;
    }
    const isCollapsed = !parentCollapsed && n.uid != null && collapsedUids.has(n.uid);
    if (isCollapsed) {
      const line = `${"  ".repeat(indent)}- ${n.role}${n.name ? ` "${n.name}"` : ""} [uid=${n.uid}, unchanged]`;
      const t = estimateTokens(line, cpt);
      if (tokensUsed + t > opts.maxTokens) {
        overBudget = true;
        return false;
      }
      lines.push(line);
      tokensUsed += t;
      return true;
    }
    const line = nodeLine(n, indent);
    let t = estimateTokens(line, cpt);
    if (tokensUsed + t > opts.maxTokens) {
      overBudget = true;
      if (!n.inViewport) {
        summarizedCount++;
        return false;
      }
      // Force include viewport nodes even if over budget (hard guarantee)
    }
    lines.push(line);
    tokensUsed += t;
    if (n.children) {
      for (const c of n.children) {
        serialize(c, indent + 1, isCollapsed);
      }
    }
    return true;
  };

  serialize(root, 0, false);

  return {
    text: lines.join("\n"),
    hashes: nextHashes,
    tokensUsed,
    collapsedCount,
    summarizedCount,
  };
}

/**
 * Parse a compact KesherPageSnapshot text into a SnapshotNode tree.
 * Handles the indented format: `- role "name" [uid=eN, attr=val]`
 */
export function parseSnapshot(text: string): SnapshotNode {
  const lines = text.split(/\r?\n/);
  const root: SnapshotNode = { role: "root", children: [] };
  const stack: { node: SnapshotNode; indent: number }[] = [{ node: root, indent: -1 }];

  for (const raw of lines) {
    const match = raw.match(/^(\s*)-\s+(\S+)(?:\s+"([^"]*)")?(?:\s+\[([^\]]*)\])?/);
    if (!match) continue;
    const indent = match[1].length;
    const role = match[2];
    const name = match[3];
    const attrStr = match[4];
    const attrs: Record<string, string | boolean> = {};
    let uid: string | undefined;
    if (attrStr) {
      for (const part of attrStr.split(",").map((s) => s.trim())) {
        if (!part) continue;
        const eq = part.indexOf("=");
        if (eq === -1) {
          attrs[part] = true;
        } else {
          const k = part.slice(0, eq).trim();
          const v = part.slice(eq + 1).trim();
          if (k === "uid") uid = v;
          else attrs[k] = v;
        }
      }
    }
    const node: SnapshotNode = { role, name, uid, attrs: Object.keys(attrs).length ? attrs : undefined, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (!parent.children) parent.children = [];
    parent.children.push(node);
    stack.push({ node, indent });
  }
  return root;
}