import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { AgentTool, ToolContext } from "./tools.js";
import { type Indexed, indexProject, ranks } from "./code-intel.js";

/**
 * `get_repo_outline` (CH-4, c-38 B4): the project's exported API in a hard ceiling of 1,024 tokens, so the first
 * call in an unknown project shows where things live and the model edits sooner. TypeScript/JavaScript files are
 * read with the TypeScript compiler API (exported functions, classes, interfaces, types, enums, consts and
 * re-exports); other languages use the regex index of `code_map`. The `typescript` package is a dev tool of the
 * repo, not a runtime dependency: where it cannot be loaded, a line-based reader of `export` statements is used.
 */

/** The ceiling in tokens (about 4 characters each; the output is cut to fit, never past it). */
export const OUTLINE_MAX_TOKENS = 1_024;
/** Characters per token for the ceiling. */
const CHARS_PER_TOKEN = 4;

const TS_EXT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

/** The part of the TypeScript API used here (loaded at run time, so the app never needs the package). */
type TsApi = typeof import("typescript");

let tsLoad: Promise<TsApi | undefined> | undefined;

/** @returns The TypeScript compiler API, or undefined where the package is not installed. */
export function loadTypeScript(): Promise<TsApi | undefined> {
  tsLoad ??= import("typescript").then((m) => ((m as { default?: TsApi }).default ?? m) as TsApi, () => undefined);
  return tsLoad;
}

/** Kind words for the outline, shortest first: `fn`, `class`, `type`… */
function kindOf(ts: TsApi, node: import("typescript").Node): string | undefined {
  if (ts.isFunctionDeclaration(node)) return "fn";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (ts.isModuleDeclaration(node)) return "namespace";
  return undefined;
}

/**
 * The names a TypeScript or JavaScript file exports, read with the TypeScript compiler API.
 *
 * @param ts - The TypeScript API.
 * @param text - The file.
 * @param fileName - Its name (for the script kind: .ts, .tsx, .js…).
 * @returns Lines like `fn codeMap`, `class Session`, `const MAX`, `* from ./x`.
 */
export function exportsWithTs(ts: TsApi, text: string, fileName: string): string[] {
  const src = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const out: string[] = [];
  const exported = (n: import("typescript").Node) => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const node of src.statements) {
    if (ts.isExportDeclaration(node)) {
      const from = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? ` from ${node.moduleSpecifier.text}` : "";
      if (!node.exportClause) out.push(`*${from}`);
      else if (ts.isNamedExports(node.exportClause)) out.push(...node.exportClause.elements.map((e) => `${e.name.text}${from}`));
      else out.push(`* as ${node.exportClause.name.text}${from}`);
      continue;
    }
    if (ts.isExportAssignment(node)) {
      out.push("default");
      continue;
    }
    if (!exported(node)) continue;
    if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name)) out.push(`const ${d.name.text}`);
      continue;
    }
    const kind = kindOf(ts, node);
    const name = (node as { name?: { text?: string } }).name?.text ?? "default";
    if (kind) out.push(`${kind} ${name}`);
  }
  return [...new Set(out)];
}

/**
 * The exported names of a TypeScript or JavaScript file without the compiler: one `export` statement per line.
 *
 * @param text - The file.
 * @returns The same shape of lines as {@link exportsWithTs}.
 */
export function exportsByLine(text: string): string[] {
  const out: string[] = [];
  const kinds: Record<string, string> = { function: "fn", class: "class", interface: "interface", type: "type", enum: "enum", const: "const", let: "const", var: "const", namespace: "namespace" };
  for (const line of text.split(/\r?\n/)) {
    const m = /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var|namespace)\s+([\w$]+)/.exec(line);
    if (m) out.push(`${kinds[m[1]!.replace("*", "")]} ${m[2]}`);
    else if (/^export\s+default\b/.test(line)) out.push("default");
    else {
      const re = /^export\s+(?:type\s+)?(\*(?:\s+as\s+\w+)?|\{([^}]*)\})\s*(?:from\s+["']([^"']+)["'])?/.exec(line);
      if (!re) continue;
      const from = re[3] ? ` from ${re[3]}` : "";
      if (re[2] === undefined) out.push(`${re[1]}${from}`);
      else out.push(...re[2].split(",").map((s) => s.trim().split(/\s+as\s+/).pop()!.replace(/^type\s+/, "")).filter(Boolean).map((n) => `${n}${from}`));
    }
  }
  return [...new Set(out)];
}

/**
 * Builds the repo outline: files in order of use by the rest of the project (or matching the query first), each
 * with its exported names, cut at a hard ceiling.
 *
 * @param root - The project folder.
 * @param under - Only this subfolder (relative), if given.
 * @param query - Words: files whose path or names match come first.
 * @param maxTokens - The ceiling in tokens (about 4 characters each); default {@link OUTLINE_MAX_TOKENS}.
 * @returns The outline, never longer than `maxTokens * 4` characters.
 */
export async function repoOutline(root: string, under = ".", query = "", maxTokens = OUTLINE_MAX_TOKENS): Promise<string> {
  const budget = Math.max(64, maxTokens) * CHARS_PER_TOKEN;
  const files = await indexProject(root, under);
  if (!files.length) return "No source files found.";
  const ts = await loadTypeScript();
  const score = ranks(files);
  const words = query.toLowerCase().split(/[^\w]+/).filter((w) => w.length > 1);
  const match = (f: Indexed) => (words.length ? words.filter((w) => f.path.toLowerCase().includes(w) || f.symbols.some((s) => s.toLowerCase().includes(w))).length : 0);
  const order = [...files].sort((a, b) => match(b) - match(a) || (score.get(b.path) ?? 0) - (score.get(a.path) ?? 0) || a.path.localeCompare(b.path));
  // Room for the closing line, so the cut never goes past the ceiling.
  const room = budget - 80;
  const lines: string[] = [];
  let size = 0;
  let left = 0;
  for (const f of order) {
    if (/\.test\.[cm]?[jt]sx?$|\.d\.ts$/.test(f.path)) continue;
    if (size >= room) {
      left++;
      continue;
    }
    const ext = extname(f.path).toLowerCase();
    let names: string[];
    if (TS_EXT.has(ext)) {
      const text = await readFile(join(root, f.path), "utf8").catch(() => "");
      names = ts ? exportsWithTs(ts, text, f.path) : exportsByLine(text);
    } else names = f.symbols;
    if (!names.length) continue;
    const line = `${f.path}: ${names.join(", ")}`;
    if (size + line.length + 1 > room) {
      left++;
      continue;
    }
    lines.push(line);
    size += line.length + 1;
  }
  if (!lines.length) return "No exported names found (try code_map).";
  const out = lines.join("\n") + (left ? `\n… ${left} more files (give a query or a subfolder)` : "");
  return out.length > budget ? out.slice(0, budget) : out;
}

const str = (input: Record<string, unknown>, k: string) => (typeof input[k] === "string" ? (input[k] as string).trim() : "");
const rootOf = (ctx: ToolContext) => {
  if (!ctx.workspace) throw new Error("This conversation has no project folder.");
  return ctx.workspace;
};

/** `get_repo_outline`: the exported API of the project under 1,024 tokens. */
export const repoOutlineTool: AgentTool = {
  risk: "read",
  spec: {
    name: "get_repo_outline",
    description: "Outline of the project's exported API (files with the functions, classes, types and consts they export), at most 1,024 tokens, the files the rest of the project uses most first. Call it once at the start of a code task in a project you do not know, then read only the lines you need. Optional `query` (the task's words) puts matching files first; optional `path` limits it to a subfolder.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Words of the task: matching files come first." }, path: { type: "string", description: "A subfolder (relative)." } } },
  },
  async run(input, ctx) {
    return { output: await repoOutline(rootOf(ctx), str(input, "path") || ".", str(input, "query")) };
  },
};
