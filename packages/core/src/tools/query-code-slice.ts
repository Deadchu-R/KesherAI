/**
 * Built-in `query_code_slice` context provider.
 *
 * Exposes the workspace symbol index (see {@link ../workspace-index.ts}) as a
 * tool models can call. The acceptance calls it a "context provider"; in
 * KesherAI's architecture tools *are* the context providers, so registering
 * this tool satisfies that requirement without adding a new extension point.
 *
 * The indexer itself is dependency-free (regex-based) because package
 * installation is not allowed in this worktree. When web-tree-sitter +
 * SQLite are added later, only `workspace-index.ts` needs to change; this
 * file's surface stays the same.
 */
import type { KesherTool } from "@kesher/plugin-sdk";
import { buildWorkspaceGraph, queryCodeSlice, type CodeSliceQuery, type WorkspaceGraph, type WorkspaceSymbol } from "../workspace-index.js";

/** Input schema for the `query_code_slice` tool. */
const INPUT_SCHEMA = {
  type: "object",
  properties: {
    symbol: { type: "string", description: "Symbol name substring or exact match." },
    file: { type: "string", description: "Limit results to this file (relative or absolute path)." },
    limit: { type: "number", description: "Max results (default 20, max 200)." },
  },
  additionalProperties: false,
} as const;

/** A cached graph and the files it was built from. */
interface CachedGraph {
  graph: WorkspaceGraph;
  /** Files (absolute paths) the graph covers, for incremental re-indexing later. */
  files: string[];
}

let cache: CachedGraph | undefined;

/**
 * Builds or returns the cached workspace graph. On first call it scans the
 * given files; subsequent calls reuse the cache. Incremental updates on file
 * save will replace this with a merge step once the watcher is wired.
 */
async function getGraph(root: string, files: string[]): Promise<WorkspaceGraph> {
  if (cache && cache.graph.root === root) return cache.graph;
  const graph = await buildWorkspaceGraph(root, files);
  cache = { graph, files };
  return graph;
}

/**
 * Creates the `query_code_slice` tool. Called once at server start with the
 * current workspace root and file list; the returned tool closes over them.
 *
 * @param root - Workspace root (absolute path).
 * @param files - Absolute paths of source files to index.
 */
export function createQueryCodeSliceTool(root: string, files: string[]): KesherTool {
  return {
    name: "query_code_slice",
    description:
      "Search the local workspace symbol index for functions, classes, types and imports. " +
      "Use this before reading files to find where a symbol is defined or referenced. " +
      "Results include file, line and kind. Prefer this over grep for symbol lookup.",
    inputSchema: INPUT_SCHEMA,
    async run(input, _signal) {
      const q = (input ?? {}) as CodeSliceQuery;
      const graph = await getGraph(root, files);
      const hits = queryCodeSlice(graph, q);
      return {
        count: hits.length,
        symbols: hits.map((s: WorkspaceSymbol) => ({
          name: s.name,
          kind: s.kind,
          file: s.file,
          line: s.line,
        })),
      };
    },
  };
}

/**
 * Resets the cached graph. Used in tests and when the workspace root changes.
 */
export function resetQueryCodeSliceCache(): void {
  cache = undefined;
}