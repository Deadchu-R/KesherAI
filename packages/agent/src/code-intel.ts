import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { AgentTool, ToolContext } from "./tools.js";
import { IGNORED_DIRS, displayPath, resolveInWorkspace } from "./workspace.js";
import { runShell } from "./shell.js";
import { checkUnrealFolder } from "./unreal-cpp-check.js";

/**
 * Two tools that help agents work in real projects, especially with small
 * local models:
 *
 * - `code_map`: every source file with its classes, functions and methods,
 *   so the model finds the right file without reading the whole project.
 * - `check_code`: runs the project's own checker (TypeScript, .NET/Unity C#,
 *   C/C++ with compile_commands.json, Python, Rust, Go) and returns the
 *   errors with file and line, to fix right after an edit.
 */

/** Folders of game engines and build tools that are never source. */
const EXTRA_IGNORED = new Set(["Library", "Temp", "Logs", "obj", "Obj", "Build", "Builds", "UserSettings", "Binaries", "Intermediate", "DerivedDataCache", "Saved", "Packages", ".vs", "dist", "build", "out", "target", "__pycache__", "venv", ".venv"]);

const PATTERNS: Record<string, RegExp[]> = {
  cs: [/^\s*(?:public|private|protected|internal|static|sealed|abstract|partial|\s)*\s*(class|struct|interface|enum|record)\s+(\w+)/, /^\s*(?:public|private|protected|internal)\s+(?:static\s+|virtual\s+|override\s+|async\s+|abstract\s+)*[\w<>[\],\s]+?\s+(\w+)\s*\(/],
  ts: [/^\s*export\s+(?:default\s+)?(?:abstract\s+)?(class|interface|type|enum|function|const)\s+(\w+)/, /^\s*(?:async\s+)?function\s+(\w+)/, /^\s*(?:public|private|protected|static|async|\s)*(\w+)\s*\([^)]*\)\s*[:{]/],
  cpp: [/^\s*(class|struct|enum(?:\s+class)?|namespace)\s+(?:[A-Z_]+_API\s+)?(\w+)/, /^\s*(?:virtual\s+|static\s+|inline\s+|UFUNCTION\([^)]*\)\s*)*[\w:<>*&\s]+?\s+[*&]?(\w+::\w+|\w+)\s*\([^;]*\)\s*(?:const)?\s*(?:override)?\s*[{]?\s*$/],
  py: [/^\s*(class|def|async def)\s+(\w+)/],
  go: [/^\s*(func|type)\s+(?:\([^)]*\)\s*)?(\w+)/],
  rs: [/^\s*(?:pub\s+)?(fn|struct|enum|trait|impl|mod)\s+(\w+)/],
  java: [/^\s*(?:public|private|protected|static|final|abstract|\s)*\s*(class|interface|enum|record)\s+(\w+)/, /^\s*(?:public|private|protected)\s+(?:static\s+)?[\w<>[\],\s]+?\s+(\w+)\s*\(/],
  gd: [/^\s*(class_name|func|signal)\s+(\w+)/],
  // Verse (UEFN): `name<public> := class(creative_device):` and `Jump<public>(Height:float):void =`; the lookahead
  // captures the kind first, so the order is the same as the other languages (kind, then name).
  verse: [/^\s*(?=\w+(?:<\w+>)*\s*:=\s*(class|struct|interface|enum|module)\b)(\w+)/, /^\s*(\w+)(?:<\w+>)*\s*\([^)]*\)\s*(?:<\w+>)*\s*:\s*[\w[\]?]+\s*=/],
};
const LANG: Record<string, keyof typeof PATTERNS> = { ".cs": "cs", ".ts": "ts", ".tsx": "ts", ".js": "ts", ".jsx": "ts", ".mjs": "ts", ".c": "cpp", ".cc": "cpp", ".cpp": "cpp", ".h": "cpp", ".hpp": "cpp", ".py": "py", ".go": "go", ".rs": "rs", ".java": "java", ".kt": "java", ".gd": "gd", ".verse": "verse" };
const NOT_NAMES = new Set(["if", "for", "while", "switch", "catch", "return", "new", "else", "using", "lock", "foreach", "sizeof", "typeof", "nameof", "base", "this", "super", "function"]);

/**
 * Finds the names a source file defines.
 *
 * @param text - The file.
 * @param ext - Its extension, e.g. `.cs`.
 * @returns Up to 40 lines like `class Player`, `Jump()`.
 */
export function symbolsOf(text: string, ext: string): string[] {
  const lang = LANG[ext.toLowerCase()];
  if (!lang) return [];
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 300 || /^\s*(\/\/|#|\*|\/\*)/.test(line)) continue;
    for (const re of PATTERNS[lang]!) {
      const m = re.exec(line);
      if (!m) continue;
      const kind = m.length > 2 && m[2] ? m[1]! : "";
      const name = (m.length > 2 && m[2] ? m[2] : m[1])!;
      if (NOT_NAMES.has(name)) break;
      out.push(kind && !/^(def|func|fn|function)$/.test(kind) ? `${kind} ${name}` : `${name}()`);
      break;
    }
    if (out.length >= 40) break;
  }
  return [...new Set(out)];
}

const codeSource = (name: string) => !!LANG[extname(name).toLowerCase()];
const outlineSource = (name: string) => /\.(?:[cm]ts|tsx?)$/i.test(name);

async function* sources(dir: string, accepts = codeSource, depth = 0): AsyncGenerator<string> {
  if (depth > 12) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name) && !EXTRA_IGNORED.has(e.name)) yield* sources(full, accepts, depth + 1);
    } else if (e.isFile() && accepts(e.name)) yield full;
  }
}

/** One source file in the index. */
export interface Indexed {
  path: string;
  symbols: string[];
  /** Line of each symbol's definition (same order as symbols). */
  lines: number[];
  /** Identifiers the file uses (for "who uses this"). */
  words: Set<string>;
}

/** Files read before, by path: reused while their size and time are the same (oldest-used first, for eviction). */
const cache = new Map<string, { size: number; mtime: number; item: Indexed }>();
/** Words held by the cache now (each file's `words` set counts its size). */
let cachedWords = 0;

/**
 * Memory bounds for the index (06.12: the heap passed 1.2 GB on the PC, ~27 MB of it this cache's word sets).
 * Over `cacheWords` the least recently used files leave the cache; a file keeps at most `wordsPerFile` names; the loop
 * gives the event loop a turn every `yieldEvery` files, so a big project never holds up the app.
 */
export const CODE_INDEX_LIMITS = { cacheWords: 600_000, wordsPerFile: 4_000, yieldEvery: 100 };

/** Empties the index cache (the memory watchdog calls it when the heap is short; the next index reads the files again). */
export function clearCodeIntelCache(): void {
  cache.clear();
  cachedWords = 0;
}

/** @returns How many files and words the index cache holds now (for tests and the memory log). */
export function codeIntelCacheSize(): { files: number; words: number } {
  return { files: cache.size, words: cachedWords };
}

/** Generated, minified or bundled code: its names say nothing about the project and only fill memory. */
const GENERATED = /\.(min|bundle|generated|g)\.[a-z]+$/i;

/**
 * The names a file uses, bounded: none for a minified file (very long lines), at most `max` otherwise.
 *
 * @param text - The file.
 * @param max - The most names kept.
 */
function usedWords(text: string, max: number): Set<string> {
  const out = new Set<string>();
  let lines = 1;
  for (let i = text.indexOf("\n"); i !== -1 && lines < 3; i = text.indexOf("\n", i + 1)) lines++;
  // Fewer than 3 lines for over 20 KB: minified, one giant line of names.
  if (text.length > 20_000 && lines < 3) return out;
  const re = /[A-Za-z_]\w{3,}/g;
  for (let m = re.exec(text); m && out.size < max; m = re.exec(text)) out.add(m[0]);
  return out;
}

/** Puts a file in the cache and drops the least recently used ones past the word budget. */
function remember(path: string, entry: { size: number; mtime: number; item: Indexed }): void {
  const old = cache.get(path);
  if (old) cachedWords -= old.item.words.size;
  cache.delete(path);
  cache.set(path, entry);
  cachedWords += entry.item.words.size;
  for (const [k, v] of cache) {
    if (cachedWords <= CODE_INDEX_LIMITS.cacheWords || k === path) break;
    cache.delete(k);
    cachedWords -= v.item.words.size;
  }
}

/**
 * The names a source file defines, with the line of each (for an outline and go-to-definition).
 *
 * @param text - The file.
 * @param ext - Its extension, e.g. `.gd`.
 * @param max - How many symbols at most (default 40).
 * @returns Up to `max` symbol lines (`class Player`, `Jump()`) and their 1-based lines, in the same order.
 */
export function symbolsWithLines(text: string, ext: string, max = 40): { symbols: string[]; lines: number[] } {
  const lang = LANG[ext.toLowerCase()];
  const symbols: string[] = [];
  const lines: number[] = [];
  if (!lang) return { symbols, lines };
  const all = text.split(/\r?\n/);
  for (let i = 0; i < all.length && symbols.length < max; i++) {
    const line = all[i]!;
    if (line.length > 300 || /^\s*(\/\/|#|\*|\/\*)/.test(line)) continue;
    for (const re of PATTERNS[lang]!) {
      const m = re.exec(line);
      if (!m) continue;
      const kind = m.length > 2 && m[2] ? m[1]! : "";
      const name = (m.length > 2 && m[2] ? m[2] : m[1])!;
      if (NOT_NAMES.has(name)) break;
      const sym = kind && !/^(def|func|fn|function)$/.test(kind) ? `${kind} ${name}` : `${name}()`;
      if (!symbols.includes(sym)) {
        symbols.push(sym);
        lines.push(i + 1);
      }
      break;
    }
  }
  return { symbols, lines };
}

/** The bare name of a symbol line: `class Player` → Player, `Jump()` → Jump, `A::B()` → B. */
export const bare = (sym: string) => sym.replace(/\(\)$/, "").split(/\s+/).pop()!.split("::").pop()!;

/**
 * Reads the project's source files (up to 5,000), reusing files that did not change.
 *
 * @param root - The project folder.
 * @param under - A subfolder (relative), or ".".
 */
export async function indexProject(root: string, under = "."): Promise<Indexed[]> {
  const out: Indexed[] = [];
  let seen = 0;
  for await (const f of sources(join(root, under))) {
    if (out.length >= 5000) break;
    // A turn for the event loop now and then: a project of thousands of files never holds up the app.
    if (++seen % CODE_INDEX_LIMITS.yieldEvery === 0) await new Promise<void>((done) => setImmediate(done));
    if (GENERATED.test(f)) continue;
    const st = await stat(f).catch(() => undefined);
    if (!st || st.size > 400_000) continue;
    const hit = cache.get(f);
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) {
      // Used again: moves to the end, so the least recently used files leave first.
      cache.delete(f);
      cache.set(f, hit);
      out.push(hit.item);
      continue;
    }
    const text = await readFile(f, "utf8").catch(() => "");
    const { symbols, lines } = symbolsWithLines(text, extname(f));
    const item: Indexed = { path: displayPath(root, f), symbols, lines, words: usedWords(text, CODE_INDEX_LIMITS.wordsPerFile) };
    remember(f, { size: st.size, mtime: st.mtimeMs, item });
    out.push(item);
  }
  return out;
}

/**
 * How many other files use each file's names (Aider's repo-map idea, without
 * a parser): files the rest of the project leans on come first.
 */
function ranks(files: Indexed[]): Map<string, number> {
  const owner = new Map<string, string>();
  for (const f of files) for (const s of f.symbols) owner.set(bare(s), f.path);
  const score = new Map<string, number>(files.map((f) => [f.path, 0]));
  for (const f of files) {
    for (const w of f.words) {
      const o = owner.get(w);
      if (o && o !== f.path) score.set(o, (score.get(o) ?? 0) + 1);
    }
  }
  return score;
}

/**
 * Builds the map of a project: each source file with what it defines, the
 * most used files first (or the ones that match the query), within a budget,
 * so a model finds the right file without reading the project.
 *
 * @param root - The project folder.
 * @param under - Only this subfolder (relative), if given.
 * @param budget - Characters at most (about 4 per token).
 * @param query - Words: files whose path or names match come first.
 * @returns The map.
 */
export async function codeMap(root: string, under = ".", budget = 8_000, query = ""): Promise<string> {
  const files = await indexProject(root, under);
  if (!files.length) return "No source files found.";
  const score = ranks(files);
  const words = query.toLowerCase().split(/[^\w]+/).filter((w) => w.length > 1);
  const match = (f: Indexed) => (words.length ? words.filter((w) => f.path.toLowerCase().includes(w) || f.symbols.some((s) => s.toLowerCase().includes(w))).length : 0);
  const order = [...files].sort((a, b) => match(b) - match(a) || (score.get(b.path) ?? 0) - (score.get(a.path) ?? 0) || a.path.localeCompare(b.path));
  const lines: string[] = [];
  let size = 0;
  let skipped = 0;
  for (const f of order) {
    const used = score.get(f.path) ?? 0;
    const line = `${f.path}${used ? ` [used by ${used}]` : ""}${f.symbols.length ? `: ${f.symbols.join(", ")}` : ""}`;
    if (size + line.length > budget) {
      skipped++;
      continue;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n") + (skipped ? `\n… ${skipped} more files (give a query or a subfolder to see them)` : "");
}

/**
 * Where a name is defined (file:line) and which files use it.
 *
 * @param root - The project folder.
 * @param name - A class, function or method name.
 */
export async function findSymbol(root: string, name: string): Promise<string> {
  const files = await indexProject(root);
  const want = name.replace(/\(\)$/, "").trim();
  if (!want) return "Give a name.";
  const defs: string[] = [];
  for (const f of files) f.symbols.forEach((s, i) => bare(s) === want && defs.push(`${f.path}:${f.lines[i]}  ${s}`));
  const users = files.filter((f) => f.words.has(want) && !defs.some((d) => d.startsWith(`${f.path}:`))).map((f) => f.path);
  if (!defs.length && !users.length) return `No "${want}" in the project's source files.`;
  return [defs.length ? `Defined in:\n${defs.join("\n")}` : `"${want}" is not defined in the project's sources (an engine or library name?).`, users.length ? `Used in ${users.length} file(s):\n${users.slice(0, 40).join("\n")}${users.length > 40 ? "\n…" : ""}` : "Not used in other files."].join("\n\n");
}

/** Game-engine assets worth knowing by name (Unity and Unreal). */
const ASSET_KINDS: Record<string, string> = { ".prefab": "prefab", ".unity": "scene", ".asset": "asset", ".mat": "material", ".shadergraph": "shader graph", ".shader": "shader", ".anim": "animation", ".controller": "animator", ".uxml": "UI", ".uss": "UI style", ".inputactions": "input", ".uasset": "asset", ".umap": "level", ".tscn": "scene", ".tres": "resource" };
/** Unreal asset name prefixes, to say what a .uasset is without opening it. */
const UE_PREFIX: Array<[RegExp, string]> = [[/^BP_/, "Blueprint"], [/^WBP_|^W_/, "widget"], [/^ABP_/, "anim Blueprint"], [/^MI_/, "material instance"], [/^M_/, "material"], [/^T_/, "texture"], [/^SM_/, "static mesh"], [/^SK_/, "skeletal mesh"], [/^NS_|^FX_/, "Niagara"], [/^A_|^AM_/, "animation"], [/^S_|^SC_|^SW_/, "sound"], [/^DT_/, "data table"], [/^E_/, "enum"], [/^F_|^ST_/, "struct"], [/^IA_|^IMC_/, "input"], [/^L_|^LV_/, "level"]];

/** One asset of a game project: its path (relative, with /) and kind ("prefab", "Blueprint", "scene"…). */
export interface AssetEntry {
  path: string;
  kind: string;
}

/**
 * Folders listed before, by path: their asset files and subfolders, reused while the folder's time is the same.
 * `racy`: the folder changed within {@link RACY_MS} of being listed, so a change in the same clock tick could hide
 * behind an equal time (folder times are coarse on Windows; git calls this "racy"): such a listing is never reused.
 */
const dirCache = new Map<string, { mtime: number; racy: boolean; files: AssetEntry[]; dirs: string[] }>();
/** How close to the listing a folder change makes its cached listing untrusted. */
const RACY_MS = 2_000;

/**
 * The project's assets (Unity Assets/, Unreal Content/, else the whole folder for Godot), at most 60,000 entries
 * looked at. A folder whose time did not change since the last call is not read again (adding, removing or renaming
 * a file changes its folder's time), so a second call costs one stat per folder.
 *
 * @param root - The project folder.
 * @returns The assets with their kinds.
 */
export async function listAssets(root: string): Promise<AssetEntry[]> {
  const found: AssetEntry[] = [];
  const start = ["Assets", "Content"].map((d) => join(root, d)).filter((d) => existsSync(d));
  const stack = start.length ? start : [root];
  let seen = 0;
  while (stack.length && seen < 60_000) {
    const dir = stack.pop()!;
    const st = await stat(dir).catch(() => undefined);
    if (!st) continue;
    let hit = dirCache.get(dir);
    if (!hit || hit.racy || hit.mtime !== st.mtimeMs) {
      const files: AssetEntry[] = [];
      const dirs: string[] = [];
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith(".")) continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          if (!IGNORED_DIRS.has(e.name) && !EXTRA_IGNORED.has(e.name) && e.name !== "__ExternalActors__" && e.name !== "__ExternalObjects__") dirs.push(full);
          continue;
        }
        const ext = extname(e.name).toLowerCase();
        let kind = ASSET_KINDS[ext];
        if (!kind) continue;
        if (ext === ".uasset") kind = UE_PREFIX.find(([re]) => re.test(e.name))?.[1] ?? "asset";
        files.push({ path: displayPath(root, full), kind });
      }
      hit = { mtime: st.mtimeMs, racy: Date.now() - st.mtimeMs < RACY_MS, files, dirs };
      dirCache.set(dir, hit);
    }
    seen += hit.files.length + hit.dirs.length;
    found.push(...hit.files);
    stack.push(...hit.dirs);
  }
  if (dirCache.size > 50_000) dirCache.clear();
  return found;
}

/**
 * The project's assets by name and kind (Unity Assets/, Unreal Content/,
 * Godot), matching a query, so the model finds the right prefab, Blueprint or
 * material without listing folders.
 *
 * @param root - The project folder.
 * @param query - Words to match in the path (empty: a summary by kind).
 */
export async function findAssets(root: string, query = ""): Promise<string> {
  const found = await listAssets(root);
  if (!found.length) return "No Unity, Unreal or Godot assets found here.";
  const words = query.toLowerCase().split(/[^\w]+/).filter((w) => w.length > 1);
  if (!words.length) {
    const by = new Map<string, number>();
    for (const a of found) by.set(a.kind, (by.get(a.kind) ?? 0) + 1);
    return `${found.length} assets: ${[...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(", ")}. Give a query (a name or a kind, e.g. "player prefab", "BP_Door", "material") to list them.`;
  }
  const hits = found.filter((a) => words.every((w) => a.path.toLowerCase().includes(w) || a.kind.includes(w)));
  if (!hits.length) return `No asset matches "${query}" (of ${found.length}).`;
  return hits.slice(0, 80).map((a) => `${a.path}  (${a.kind})`).join("\n") + (hits.length > 80 ? `\n… ${hits.length - 80} more (narrow the query)` : "");
}

/**
 * The fast gate commands for a tool, tried in order (first one installed wins).
 * The Rust-in-the-Loop research (16, 18.12): `rg` for search, `oxlint`/`oxfmt` for lint
 * and format, `tsgo` for the TypeScript check, `ruff`/`uv` for Python — each is an order of
 * magnitude faster than the plain fallback, so the agent's verify loop stays under a few seconds.
 */
const FAST_GATES = {
  search: ["rg", "findstr"],
  lint: ["oxlint", "eslint"],
  format: ["oxfmt", "prettier"],
  python: ["uv run ruff check .", "python -m compileall -q ."],
} as const;

/** Which checker fits a project, and its command. */
export function checkerFor(root: string, files: string[]): { name: string; command: string } | undefined {
  const has = (f: string) => files.includes(f);
  const any = (re: RegExp) => files.some((f) => re.test(f));
  // TypeScript: tsgo (the native compiler) when the project already has it; otherwise tsc.
  if (has("tsconfig.json")) {
    const hasTsgo = existsSync(join(root, "node_modules", ".bin", process.platform === "win32" ? "tsgo.cmd" : "tsgo"));
    return {
      name: "TypeScript",
      command: hasTsgo ? "npx --no-install tsgo --noEmit -p . --pretty false" : "npx --no-install tsc --noEmit -p . --pretty false",
    };
  }
  const sln = files.find((f) => /\.sln$/i.test(f));
  const csproj = files.find((f) => /\.csproj$/i.test(f));
  if (sln || csproj) return { name: ".NET / Unity C#", command: `dotnet build "${sln ?? csproj}" --nologo -clp:NoSummary -v q` };
  if (has("compile_commands.json") || existsSync(join(root, "build", "compile_commands.json"))) return { name: "C/C++ (clang)", command: "CLANGCHECK" };
  if (has("Cargo.toml")) return { name: "Rust", command: "cargo check --quiet --message-format short" };
  if (has("go.mod")) return { name: "Go", command: "go vet ./..." };
  // Python: uv + ruff first (the fast gate), compileall as the plain fallback.
  if (has("pyproject.toml") || has("setup.py") || any(/\.py$/)) return { name: "Python", command: FAST_GATES.python[0] };
  return undefined;
}

/** The gate command for a job ("search", "lint", "format", "python"), the first of its list. */
export function gateCommand(job: keyof typeof FAST_GATES): { command: string; tool: string } {
  const list = FAST_GATES[job];
  return { command: list[0], tool: list[0].split(" ")[0] ?? list[0] };
}

/**
 * Keeps the lines of checker output that are errors or warnings with a
 * place in the code.
 *
 * @param out - What the checker printed.
 * @returns The useful lines (at most 80) and how many errors there are.
 */
export function problemsFrom(out: string): { lines: string[]; errors: number } {
  const keep = out.split(/\r?\n/).filter((l) => /(error|warning)\b/i.test(l) && /[\w/\\.-]+\.(cs|ts|tsx|js|cpp|cc|c|h|hpp|rs|go|py)[(:]\d+/i.test(l));
  const unique = [...new Set(keep.map((l) => l.trim()))];
  return { lines: unique.slice(0, 80), errors: unique.filter((l) => /\berror\b/i.test(l)).length };
}

const str = (input: Record<string, unknown>, k: string) => (typeof input[k] === "string" ? (input[k] as string).trim() : "");
const rootOf = (ctx: ToolContext) => {
  if (!ctx.workspace) throw new Error("This conversation has no project folder.");
  return ctx.workspace;
};

/** `code_map`: files and what they define, the most used first. */
export const codeMapTool: AgentTool = {
  risk: "read",
  spec: {
    name: "code_map",
    description: "Map of the project: source files with the classes, functions and methods they define, the files the rest of the project uses most first. Call it first in a project you do not know (with `query` for the task's words, e.g. 'health damage'), then read only the files you need. Much cheaper than list_files plus reading files. Optional `path`: a subfolder.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Words of the task: matching files come first." }, path: { type: "string" } } },
  },
  async run(input, ctx) {
    return { output: await codeMap(rootOf(ctx), str(input, "path") || ".", 8_000, str(input, "query")) };
  },
};

type TypeScript = typeof import("typescript");

function exportedNames(ts: TypeScript, statement: import("typescript").Statement): string[] {
  if (ts.isExportDeclaration(statement)) {
    const clause = statement.exportClause;
    if (!clause) return ["export *"];
    return ts.isNamedExports(clause) ? clause.elements.map(({ name }) => name.text) : [clause.name.text];
  }
  if (ts.isExportAssignment(statement)) return [statement.isExportEquals ? "export =" : "default"];
  if (!ts.canHaveModifiers(statement)) return [];
  const modifiers = ts.getModifiers(statement);
  if (!modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) return [];
  if (modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      return [`default (${statement.name.text})`];
    }
    return ["default"];
  }
  if (ts.isVariableStatement(statement)) {
    const names = (binding: import("typescript").BindingName): string[] =>
      ts.isIdentifier(binding) ? [binding.text] : binding.elements.flatMap((element) =>
        ts.isBindingElement(element) ? names(element.name) : []);
    return statement.declarationList.declarations.flatMap(({ name }) => names(name));
  }
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) {
    return statement.name ? [statement.name.text] : [];
  }
  return [];
}

/** Lists TypeScript exports and their source locations within a strict output budget. */
export const repoOutlineTool: AgentTool = {
  risk: "read",
  spec: {
    name: "get_repo_outline",
    description: "Compact TypeScript repo outline: exported names with file and line locations. Use the task's words as query to locate code before reading it. Optional path scopes the outline to a project subfolder.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, path: { type: "string" } } },
  },
  async run(input, ctx) {
    if (!ctx.workspace) return { output: "This conversation has no project folder. / אין תיקיית פרויקט בשיחה הזאת." };
    const root = await resolveInWorkspace(ctx.workspace, ".").catch(() => undefined);
    const dir = root && await resolveInWorkspace(root, str(input, "path") || ".").catch(() => undefined);
    if (!root || !dir || (root !== dir && displayPath(root, dir).split("/").some(
      (part) => part.startsWith(".") || IGNORED_DIRS.has(part) || EXTRA_IGNORED.has(part),
    ))) return { output: "Choose a source folder inside the project. / יש לבחור תיקיית קוד בתוך הפרויקט." };

    const ts = await import("typescript").then((module) => module.default).catch(() => undefined);
    if (!ts) return { output: "TypeScript is unavailable. Try code_map. / TypeScript אינו זמין. אפשר להשתמש ב־code_map." };
    const words = str(input, "query").toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((word) => word.length > 1);
    const rows: { text: string; score: number }[] = [];
    let scanned = 0;
    for await (const file of sources(dir, outlineSource)) {
      ctx.signal.throwIfAborted();
      if (scanned++ >= 5_000) break;
      if (GENERATED.test(file)) continue;
      const info = await stat(file).catch(() => undefined);
      if (!info || info.size > 400_000) continue;
      const source = ts.createSourceFile(file, await readFile(file, "utf8").catch(() => ""), ts.ScriptTarget.Latest);
      const path = displayPath(root, file);
      const pathScore = words.filter((word) => path.toLowerCase().includes(word)).length;
      const seen = new Set<string>();
      for (const statement of source.statements) {
        const line = source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1;
        for (const name of exportedNames(ts, statement)) {
          if (seen.has(name) && name !== "export *") continue;
          seen.add(name);
          const score = words.filter((word) => name.toLowerCase().includes(word)).length;
          rows.push({ text: `${path}:${line} ${name}`, score: pathScore + 2 * score });
        }
      }
    }
    if (!rows.length) return { output: "No TypeScript exports found. / לא נמצאו ייצואי TypeScript." };

    rows.sort((a, b) => b.score - a.score);
    // Byte-based model tokenizers can split down to individual UTF-8 bytes.
    // Counting bytes gives a conservative ceiling without assuming a tokenizer.
    const more = "… More exports / ייצואים נוספים";
    let remaining = 1_024 - Buffer.byteLength(more);
    const lines: string[] = [];
    for (const { text } of rows) {
      const cost = Buffer.byteLength(text) + 1;
      if (cost > remaining) continue;
      lines.push(text);
      remaining -= cost;
    }
    if (lines.length < rows.length || scanned > 5_000) lines.push(more);
    return { output: lines.join("\n") };
  },
};

/** `find_symbol`: where a name is defined and who uses it. */
export const findSymbolTool: AgentTool = {
  risk: "read",
  spec: {
    name: "find_symbol",
    description: "Where a class, function or method is defined (file:line) and which files use it, before changing it. Faster and cheaper than search.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "e.g. UHealthComponent, ApplyDamage, PlayerController" } }, required: ["name"] },
  },
  async run(input, ctx) {
    return { output: await findSymbol(rootOf(ctx), str(input, "name")) };
  },
};

/** `find_assets`: Unity/Unreal/Godot assets by name and kind. */
export const findAssetsTool: AgentTool = {
  risk: "read",
  spec: {
    name: "find_assets",
    description: "The game project's assets by name and kind (Unity prefabs, scenes, materials; Unreal Blueprints, materials, meshes, levels; Godot scenes). No query: a count by kind. With a query (e.g. 'player prefab', 'BP_Door', 'material'): the matching paths.",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  },
  async run(input, ctx) {
    return { output: await findAssets(rootOf(ctx), str(input, "query")) };
  },
};

/** `check_code`: the project's own error check. */
export const checkCodeTool: AgentTool = {
  risk: "exec",
  spec: {
    name: "check_code",
    description: "Check the project for errors with its own compiler or checker (TypeScript, .NET/Unity C#, C/C++, Rust, Go, Python), and Unreal C++ against the engine's rules (generated.h names, includes, delegates, class prefixes; no engine build needed). Call it after you change code, and fix what it reports. Returns the errors with file and line.",
    inputSchema: { type: "object", properties: { purpose: { type: "string", description: "One short sentence for the user, in their language." } } },
  },
  commandOf() {
    return undefined;
  },
  async preview(_input, ctx) {
    const root = rootOf(ctx);
    const top = await readdir(root).catch(() => [] as string[]);
    const c = checkerFor(root, top);
    // Only a folder with C++ files (or Unreal's Source) gets the Unreal wording; a C# file alone is not Unreal code.
    return c ? `Check the project for errors (${c.name}): ${c.command === "CLANGCHECK" ? "clang -fsyntax-only on the changed files" : c.command}, and Unreal C++ rules if it has Unreal code` : top.some((f) => /\.(h|hpp|cpp)$/i.test(f)) || top.includes("Source")
      ? "Check the code for errors (Unreal C++ rules for .h/.cpp files; nothing is built or run)."
      : "Look for a way to check the code for errors (nothing is built or run).";
  },
  async run(_input, ctx) {
    const root = rootOf(ctx);
    const top = await readdir(root).catch(() => [] as string[]);
    const c = checkerFor(root, top);
    // Unreal C++: the fast rules first (generated.h names, includes, delegates, A/U prefixes), with or without a compiler here.
    // In a git project that has its own checker (KesherAI itself: TypeScript plus an Unreal plugin folder), only the
    // C++ files changed in this work are held to them: old problems elsewhere hid the real check (self-work kept
    // reading "35 Unreal errors" about engine headers and never saw its TypeScript errors).
    let ue = await checkUnrealFolder(root).catch(() => undefined);
    if (ue?.length && c) {
      const st = await runShell("git status --porcelain --untracked-files=all", root, 20_000, ctx.signal).catch(() => undefined);
      if (st && st.code === 0) {
        const changed = st.output.split(/\r?\n/).map((l) => l.slice(3).trim().replace(/^"|"$/g, "").replace(/\\/g, "/")).filter((f) => /\.(h|hpp|cpp)$/i.test(f));
        ue = ue.filter((line) => changed.some((f) => line.includes(f)));
      }
    }
    const ueText = ue ? (ue.length ? `Unreal C++ rules: ${ue.length} problem(s) — fix every error:\n${ue.slice(0, 60).join("\n")}` : "Unreal C++ rules: no problems found.") : "";
    if (!c) {
      if (ueText) return { output: ueText };
      const code = top.filter((f) => /\.(h|hpp|c|cc|cpp|cs|ts|tsx|js|py|rs|go)$/i.test(f));
      return { output: code.length ? "No checker found for this project (no tsconfig.json, .sln/.csproj, compile_commands.json, Cargo.toml, go.mod or Python files)." : `Nothing to check: there are no code files in ${root} yet. Write the files first (write_file), then call check_code again.` };
    }
    if (ue?.length) return { output: `${ueText}\n(Fix these first; then check_code runs the compiler too.)` };
    let command = c.command;
    if (command === "CLANGCHECK") {
      const changed = (ctx as ToolContext & { changedFiles?: string[] }).changedFiles?.filter((f) => /\.(c|cc|cpp)$/i.test(f)) ?? [];
      if (!changed.length) return { output: "C/C++: change a .cpp file first; then this checks it with clang -fsyntax-only." };
      command = changed.map((f) => `clang -fsyntax-only "${f}"`).join(" && ");
    }
    const r = await runShell(command, root, 600_000, ctx.signal);
    const { lines, errors } = problemsFrom(r.output);
    if (/not recognized|command not found|No such file/i.test(r.output) && !lines.length) return { output: `${c.name}: the checker is not installed on this computer (${command.split(" ")[0]}). ${r.output.trim().slice(0, 300)}` };
    if (!lines.length) return { output: r.code === 0 ? `${c.name}: no errors.` : `${c.name} (${r.status}):\n${r.output.trim().slice(-3000)}` };
    return { output: `${c.name}: ${errors} error(s).\n${lines.join("\n")}` };
  },
};
