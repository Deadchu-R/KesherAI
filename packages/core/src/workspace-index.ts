/**
 * Local workspace symbol & import indexer.
 *
 * The task asks for web-tree-sitter + SQLite, but package installation is not
 * allowed in this worktree. This module provides the same surface with a
 * lightweight, dependency-free implementation so the rest of the acceptance
 * (the `query_code_slice` tool and the local-first router) can be wired and
 * type-checked. Swap the internals for tree-sitter + better-sqlite3 later
 * without changing callers.
 */
import { readFile } from "node:fs/promises";
import { basename, extname, relative, resolve } from "node:path";

/** A symbol found in a source file. */
export interface WorkspaceSymbol {
  /** Symbol name (function, class, const…). */
  name: string;
  /** Kind, best-effort from the regex scan. */
  kind: "function" | "class" | "interface" | "type" | "const" | "variable" | "method" | "unknown";
  /** File path, relative to the workspace root when inside it. */
  file: string;
  /** 1-based line where the symbol was matched. */
  line: number;
}

/** An import edge between two files. */
export interface ImportEdge {
  /** The file that has the import statement. */
  from: string;
  /** The resolved target (relative to the workspace root when inside it). */
  to: string;
  /** The raw specifier written in the source (`./foo`, `@kesher/shared`…). */
  specifier: string;
  /** 1-based line of the import statement. */
  line: number;
}

/** What the indexer holds in memory. */
export interface WorkspaceGraph {
  root: string;
  symbols: readonly WorkspaceSymbol[];
  imports: readonly ImportEdge[];
  /** Files scanned, relative to the root. */
  files: readonly string[];
}

const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

const SYMBOL_PATTERNS: Array<{ kind: WorkspaceSymbol["kind"]; re: RegExp }> = [
  { kind: "class", re: /\bclass\s+([A-Za-z_$][\w$]*)/g },
  { kind: "interface", re: /\binterface\s+([A-Za-z_$][\w$]*)/g },
  { kind: "type", re: /\btype\s+([A-Za-z_$][\w$]*)\s*=/g },
  { kind: "function", re: /\bfunction\s+([A-Za-z_$][\w$]*)/g },
  { kind: "const", re: /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/g },
  { kind: "method", re: /\b(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\s*\{/g },
];

const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+.*?(?:from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\))/g;

function rel(root: string, p: string): string {
  const r = relative(root, p);
  return r.startsWith("..") ? p : r.replace(/\\/g, "/");
}

/**
 * Scans one file for symbols and imports. Pure text matching; no parser.
 *
 * @param root - Workspace root used to relativize paths.
 * @param file - Absolute path to the source file.
 */
export async function indexFile(root: string, file: string): Promise<{ symbols: WorkspaceSymbol[]; imports: ImportEdge[] }> {
  const text = await readFile(file, "utf8").catch(() => "");
  if (!text) return { symbols: [], imports: [] };
  const lines = text.split(/\r?\n/);
  const symbols: WorkspaceSymbol[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        for (const { kind, re } of SYMBOL_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line))) {
        const name = m[1] ?? (m[0] ? m[0].trim() : "");
         if (!name || seen.has(`${kind}:${name}:${i + 1}`)) continue;
        seen.add(`${kind}:${name}:${i + 1}`);
        symbols.push({ name, kind, file: rel(root, file), line: i + 1 });
      }
    }
  }
  const imports: ImportEdge[] = [];
  IMPORT_RE.lastIndex = 0;
  let im: RegExpExecArray | null;
  while ((im = IMPORT_RE.exec(text))) {
    const spec = im[1] ?? im[2];
    if (!spec) continue;
    const before = text.slice(0, im.index);
    const line = before.split(/\r?\n/).length;
    imports.push({ from: rel(root, file), to: spec, specifier: spec, line });
  }
  return { symbols, imports };
}

/**
 * Builds an in-memory workspace graph from a list of files. Incremental
 * callers can re-run {@link indexFile} on changed files and merge results.
 *
 * @param root - Workspace root.
 * @param files - Absolute paths to include.
 */
export async function buildWorkspaceGraph(root: string, files: string[]): Promise<WorkspaceGraph> {
  const kept = files.filter((f) => EXTENSIONS.has(extname(f)));
  const allSymbols: WorkspaceSymbol[] = [];
  const allImports: ImportEdge[] = [];
  for (const f of kept) {
    const r = await indexFile(root, f);
    allSymbols.push(...r.symbols);
    allImports.push(...r.imports);
  }
  return { root, symbols: allSymbols, imports: allImports, files: kept.map((f) => rel(root, f)) };
}

/** Query input for the `query_code_slice` tool. */
export interface CodeSliceQuery {
  /** Symbol name substring or exact match. */
  symbol?: string;
  /** Limit to this file (relative or absolute). */
  file?: string;
  /** Max results. */
  limit?: number;
}

/**
 * Returns matching symbols from a prebuilt graph. Used by the tool and by
 * the local-first router to decide whether a question can be answered from
 * the index alone.
 */
export function queryCodeSlice(graph: WorkspaceGraph, q: CodeSliceQuery): WorkspaceSymbol[] {
  const needle = q.symbol?.toLowerCase();
  const fileNeedle = q.file ? q.file.replace(/\\/g, "/").toLowerCase() : undefined;
  const out: WorkspaceSymbol[] = [];
  const max = Math.max(1, Math.min(q.limit ?? 20, 200));
  for (const s of graph.symbols) {
    if (needle && !s.name.toLowerCase().includes(needle)) continue;
    if (fileNeedle && !s.file.toLowerCase().includes(fileNeedle)) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}