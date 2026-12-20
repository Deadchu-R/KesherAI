import { readdir, readFile, stat } from "node:fs/promises";
import { join, extname } from "node:path";
import type { AgentTool } from "./tools.js";
import { IGNORED_DIRS } from "./workspace.js";

/** The most tokens the outline may take. */
export const OUTLINE_TOKENS = 1024;
/** Rough size of one token in characters. */
const CHARS_PER_TOKEN = 4;
const TS_EXT = new Set([".ts", ".tsx", ".mts", ".cts"]);
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 512 * 1024;

type TsApi = typeof import("typescript");

/** The TypeScript compiler API, or undefined when it is not installed (then a regex finds the exports). */
async function loadTs(): Promise<TsApi | undefined> {
  try {
    const m = (await import("typescript")) as unknown as { default?: TsApi } & TsApi;
    return m.default ?? m;
  } catch {
    return undefined;
  }
}

/**
 * The exported names of one TypeScript file, each with its kind.
 *
 * @param text - The file's source.
 * @param file - Its name (decides .ts or .tsx).
 * @param ts - The TypeScript API; without it a regex is used.
 * @returns Names like `function foo`, `class Bar`, `type Baz`.
 */
export function exportedSymbols(text: string, file: string, ts?: TsApi): string[] {
  if (!ts) {
    const out: string[] = [];
    for (const m of text.matchAll(/^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) out.push(`${m[1]} ${m[2]}`);
    return out;
  }
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
    if (!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(st) && st.name) out.push(`function ${st.name.text}`);
    else if (ts.isClassDeclaration(st) && st.name) out.push(`class ${st.name.text}`);
    else if (ts.isInterfaceDeclaration(st)) out.push(`interface ${st.name.text}`);
    else if (ts.isTypeAliasDeclaration(st)) out.push(`type ${st.name.text}`);
    else if (ts.isEnumDeclaration(st)) out.push(`enum ${st.name.text}`);
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) out.push(`const ${d.name.text}`);
  }
  return out;
}

/**
 * Lays out files with their exported symbols under a hard token ceiling.
 *
 * @param entries - File path and its exported symbols, in the order wanted.
 * @param maxTokens - The ceiling (about 4 characters a token).
 * @returns The outline text; when it is cut it says how many files are left out.
 */
export function formatOutline(entries: Array<{ path: string; symbols: string[] }>, maxTokens = OUTLINE_TOKENS): string {
  const limit = maxTokens * CHARS_PER_TOKEN;
  const lines: string[] = [];
  let used = 0;
  let shown = 0;
  for (const e of entries) {
    const names = e.symbols.map((s) => s.replace(/^\w+ /, (k) => (k === "function " ? "" : k)));
    let line = names.length ? `${e.path}: ${names.join(", ")}` : e.path;
    if (line.length > 240) line = `${line.slice(0, 240)} …`;
    // Keep room for the "left out" note.
    if (used + line.length + 1 > limit - 80) break;
    lines.push(line);
    used += line.length + 1;
    shown++;
  }
  if (shown < entries.length) lines.push(`… ${entries.length - shown} more files not shown (pass path to narrow to a folder).`);
  return lines.join("\n");
}

async function* walkTs(dir: string, rel: string): AsyncGenerator<string> {
  let items;
  try {
    items = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  for (const it of items) {
    if (it.isDirectory()) {
      if (!IGNORED_DIRS.has(it.name) && !it.name.startsWith(".")) yield* walkTs(join(dir, it.name), rel ? `${rel}/${it.name}` : it.name);
    } else if (it.isFile() && TS_EXT.has(extname(it.name)) && !/\.(test|spec|d)\.[mc]?tsx?$/.test(it.name)) yield rel ? `${rel}/${it.name}` : it.name;
  }
}

/**
 * The outline of a project: TypeScript files with their exported symbols, at most 1,024 tokens.
 *
 * @param root - The project folder.
 * @param under - A subfolder ("." for all).
 * @returns The outline text.
 */
export async function repoOutline(root: string, under = "."): Promise<string> {
  const ts = await loadTs();
  const base = under === "." ? root : join(root, under);
  const entries: Array<{ path: string; symbols: string[] }> = [];
  let n = 0;
  for await (const f of walkTs(base, under === "." ? "" : under.replace(/\\/g, "/"))) {
    if (++n > MAX_FILES) break;
    const full = join(root, f);
    const info = await stat(full).catch(() => undefined);
    if (!info || info.size > MAX_FILE_BYTES) continue;
    const symbols = exportedSymbols(await readFile(full, "utf8"), f, ts);
    if (symbols.length) entries.push({ path: f, symbols });
  }
  if (!entries.length) return "No exported TypeScript symbols found. (get_repo_outline reads .ts and .tsx files; use code_map for other languages.)";
  return formatOutline(entries);
}

/** `get_repo_outline`: exported symbols of every TypeScript file within 1,024 tokens. */
export const repoOutlineTool: AgentTool = {
  risk: "read",
  spec: {
    name: "get_repo_outline",
    description: `A short outline of a TypeScript project: each file with the names it exports, in at most ${OUTLINE_TOKENS} tokens. Call it first to find where to edit, then read only that part. Optional \`path\`: a subfolder (a smaller folder shows more detail).`,
    inputSchema: { type: "object", properties: { path: { type: "string", description: "A subfolder, relative to the project." } } },
  },
  async run(input, ctx) {
    if (!ctx.workspace) throw new Error("This conversation has no project folder.");
    const p = typeof input.path === "string" ? input.path.trim() : "";
    if (p.split(/[\\/]/).includes("..") || /^([a-zA-Z]:|[\\/])/.test(p)) throw new Error("path must be a folder inside the project.");
    return { output: await repoOutline(ctx.workspace, p || ".") };
  },
};
