/**
 * Repo Map with PageRank scoring and adaptive edit formatting.
 *
 * - PageRank ranks files by how much the rest of the project leans on them
 *   (edges = symbol references between files), so the map surfaces central
 *   modules first within any token budget.
 * - Adaptive edit format picks full rewrite for tiny files (~<300 tokens)
 *   and whitespace-tolerant SEARCH/REPLACE for larger ones, matching the
 *   existing applyCodeAnswer behaviour in packages/core/src/code-errors.ts.
 *
 * Tree-sitter is not wired here yet (no dependency allowed in this task);
 * the current regex symbol extractor from code-intel.ts feeds the same
 * graph shape, and the SQLite cache hook is left as a TODO for follow-up.
 */

import { indexProject, type Indexed } from "./code-intel.js";

/** One edge in the repo graph: source file uses a symbol owned by target file. */
interface GraphEdge {
  from: string;
  to: string;
  weight: number;
}

/** Options for {@link buildRepoMap}. */
export interface RepoMapOptions {
  /** Project root folder. */
  root: string;
  /** Subfolder under root (default "."). */
  under?: string;
  /** Character budget for the rendered map (≈4 chars per token). */
  budget?: number;
  /** Optional query: matching paths/symbols float up. */
  query?: string;
  /** PageRank damping factor (default 0.85). */
  damping?: number;
  /** Max PageRank iterations (default 20). */
  iterations?: number;
}

/** Result of {@link buildRepoMap}. */
export interface RepoMapResult {
  /** The rendered map text, within budget. */
  text: string;
  /** Files included in the map. */
  files: string[];
  /** Files skipped because of budget. */
  skipped: number;
  /** Top-ranked files (up to 10) for diagnostics. */
  topRanked: Array<{ path: string; score: number }>;
}

/** Threshold (characters) under which adaptive edit prefers full rewrite (~300 tokens ≈ 1200 chars). */
export const ADAPTIVE_REWRITE_THRESHOLD = 1200;

/**
 * Chooses the edit format for a file based on its size.
 *
 * @param fileLength - Current file length in characters.
 * @returns "rewrite" when the file fits comfortably in ~300 tokens, else "search-replace".
 */
export function pickEditFormat(fileLength: number): "rewrite" | "search-replace" {
  return fileLength <= ADAPTIVE_REWRITE_THRESHOLD ? "rewrite" : "search-replace";
}

/** Builds a sparse adjacency list and an ownership map from indexed files. */
function buildGraph(files: Indexed[]): { edges: GraphEdge[]; owners: Map<string, string> } {
  const owners = new Map<string, string>();
  for (const f of files) {
    for (const sym of f.symbols) {
      const name = sym.replace(/\(\)$/, "").split(/\s+/).pop()!.split("::").pop()!;
      if (name) owners.set(name, f.path);
    }
  }
  const edgeCounts = new Map<string, number>();
  for (const f of files) {
    for (const word of f.words) {
      const owner = owners.get(word);
      if (!owner || owner === f.path) continue;
      const key = `${f.path}|${owner}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }
  const edges: GraphEdge[] = [];
  for (const [key, weight] of edgeCounts) {
    const [from, to] = key.split("|");
    edges.push({ from: from!, to: to!, weight });
  }
  return { edges, owners };
}

/** Runs a simple weighted PageRank over the file graph. */
function runPageRank(
  files: Indexed[],
  edges: GraphEdge[],
  damping: number,
  iterations: number,
): Map<string, number> {
  const nodes = files.map((f) => f.path);
  const outWeight = new Map<string, number>();
  const incoming = new Map<string, Array<{ from: string; weight: number }>>();
  for (const n of nodes) {
    outWeight.set(n, 0);
    incoming.set(n, []);
  }
  for (const e of edges) {
    outWeight.set(e.from, (outWeight.get(e.from) ?? 0) + e.weight);
    incoming.get(e.to)?.push({ from: e.from, weight: e.weight });
  }
  let rank = new Map<string, number>(nodes.map((n) => [n, 1 / nodes.length]));
  for (let i = 0; i < iterations; i++) {
    const next = new Map<string, number>();
    for (const n of nodes) {
      let sum = 0;
      for (const e of incoming.get(n) ?? []) {
        const wOut = outWeight.get(e.from) ?? 0;
        if (wOut > 0) sum += (e.weight / wOut) * (rank.get(e.from) ?? 0);
      }
      next.set(n, (1 - damping) / nodes.length + damping * sum);
    }
    rank = next;
  }
  return rank;
}

/** Renders the ranked file list into a budgeted map string. */
function renderMap(
  files: Indexed[],
  rank: Map<string, number>,
  budget: number,
  query: string,
): RepoMapResult {
  const words = query.toLowerCase().split(/[^\w]+/).filter((w) => w.length > 1);
  const matchScore = (f: Indexed) =>
    words.length
      ? words.filter((w) => f.path.toLowerCase().includes(w) || f.symbols.some((s) => s.toLowerCase().includes(w))).length
      : 0;
  const order = [...files].sort(
    (a, b) =>
      matchScore(b) - matchScore(a) ||
      (rank.get(b.path) ?? 0) - (rank.get(a.path) ?? 0) ||
      a.path.localeCompare(b.path),
  );
  const lines: string[] = [];
  let size = 0;
  let skipped = 0;
  const included: string[] = [];
  for (const f of order) {
    const r = rank.get(f.path) ?? 0;
    const line = `${f.path}${r ? ` [rank ${r.toFixed(3)}]` : ""}${f.symbols.length ? `: ${f.symbols.join(", ")}` : ""}`;
    if (size + line.length > budget) {
      skipped++;
      continue;
    }
    lines.push(line);
    included.push(f.path);
    size += line.length + 1;
  }
  const topRanked = [...rank.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([path, score]) => ({ path, score }));
  return {
    text: lines.join("\n") + (skipped ? `\n… ${skipped} more files (give a query or a subfolder to see them)` : ""),
    files: included,
    skipped,
    topRanked,
  };
}

/**
 * Builds a repo map scored with PageRank and bounded by a character budget.
 *
 * TODO(repo-map): wire Tree-sitter parsers for richer symbols and persist the
 * graph + ranks in SQLite (node:sqlite where available, JSON fallback otherwise)
 * keyed by (root, mtime, size) so unchanged projects reuse the last ranking.
 */
export async function buildRepoMap(options: RepoMapOptions): Promise<RepoMapResult> {
  const { root, under = ".", budget = 8000, query = "", damping = 0.85, iterations = 20 } = options;
  const files = await indexProject(root, under);
  if (!files.length) {
    return { text: "No source files found.", files: [], skipped: 0, topRanked: [] };
  }
  const { edges } = buildGraph(files);
  const rank = runPageRank(files, edges, damping, iterations);
  return renderMap(files, rank, budget, query);
}