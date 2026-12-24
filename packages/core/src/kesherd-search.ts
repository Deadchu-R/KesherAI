/**
 * The first work moved into kesherd (docs/KESHERD.md): the code panel's "search in the folder". With `kesherd.enabled`
 * on and kesherd running, its `GET /v1/folder-search` reads the files, so the scan of a big folder is faster and not
 * this process's work. Off (the default), not running, too old, too slow or an odd answer: {@link searchFolder} does it here.
 */
import type { AgentTool, FastCodeIntel, FastSearch } from "@kesher/agent";
import { isKesherdCodeIntel, isKesherdCodeSearch, isKesherdFolderSearch } from "@kesher/shared";
import { searchFolder, type SearchHit } from "./folder-search.js";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** The most hits kesherd gives (its contract's `limit`). */
const MAX_LIMIT = 1000;

/** How to reach kesherd, when the setting is on. */
export interface KesherdSearchOptions {
  /** `kesherd.enabled`; off searches here without a request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 11 s: it gives up by itself after 10 s). */
  timeoutMs?: number;
}

/** The order {@link searchFolder} walks in: folder by folder, names by localeCompare, then the line. */
function byPlace(a: SearchHit, b: SearchHit): number {
  const [x, y] = [a.path.split("/"), b.path.split("/")];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.localeCompare(y[i]!);
    if (d) return d;
  }
  return x.length - y.length || a.line - b.line;
}

/** One GET; undefined when kesherd cannot answer (the caller then does the work itself). */
async function ask<T>(path: string, params: Record<string, string>, ok: (body: unknown) => body is T, o: KesherdSearchOptions, signal?: AbortSignal): Promise<T | undefined> {
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 11_000);
    const r = await (o.fetch ?? fetch)(`${target.url}${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${target.token}` }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    return ok(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

/** One GET that answers with hits, in {@link searchFolder}'s order. */
async function askHits(path: string, params: Record<string, string>, ok: (body: unknown) => body is { hits: SearchHit[] }, o: KesherdSearchOptions, signal?: AbortSignal): Promise<SearchHit[] | undefined> {
  return (await ask(path, params, ok, o, signal))?.hits.sort(byPlace);
}

/**
 * A JavaScript regular expression (flag `i`, one line at a time) rewritten for kesherd's Rust engine, or undefined
 * when the two could find different lines (look-around, back references, a pattern that matches an empty line, …):
 * the search then stays in TypeScript.
 *
 * @param source - A pattern that JavaScript accepts.
 * @returns The same pattern in Rust's syntax.
 */
export function rustPattern(source: string): string | undefined {
  if (/[\ud800-\udfff]/.test(source) || new RegExp(source, "i").test("")) return undefined;
  // JavaScript's \d and \w are ASCII only; Rust's are not.
  const sets: Record<string, string> = { d: "0-9", w: "0-9A-Za-z_" };
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const rest = source.slice(i);
    if (c === "\\") {
      const n = source[++i] ?? "";
      const set = sets[n.toLowerCase()];
      if (set && n === n.toLowerCase()) out += inClass ? set : `[${set}]`;
      else if (set && !inClass) out += `[^${set}]`;
      else if (n === "b" && !inClass) out += "(?-u:\\b)";
      else if (/^[sSt]$/.test(n) || /^[!-/:;=?@[-`{-~]$/.test(n)) out += `\\${n}`;
      else return undefined;
    } else if (inClass) {
      // Nested classes and set operators mean something only in Rust.
      if (c === "[" || /^(&&|--|~~)/.test(rest)) return undefined;
      if (c === "]") inClass = false;
      out += c;
    } else if (c === "[") {
      if (/^\[\^?\]/.test(rest)) return undefined;
      inClass = true;
      const open = rest.startsWith("[^") ? "[^" : "[";
      out += open;
      i += open.length - 1;
    } else if (rest.startsWith("(?") && !rest.startsWith("(?:")) return undefined;
    else if (c === "{" && !/^\{\d+(,\d*)?\}/.test(rest)) return undefined;
    // JavaScript's "." stops at these too.
    else if (c === ".") out += "[^\\r\\n\\x{2028}\\x{2029}]";
    else out += c;
  }
  return out;
}

/**
 * The agent's `search` tool done by kesherd (`GET /v1/code-search`), which also leaves out what `.gitignore` names.
 * Answers undefined when the setting is off, kesherd cannot answer or the pattern is not one both read the same way;
 * the tool then searches in TypeScript.
 *
 * @param options - Whether and where kesherd runs, read at each call.
 * @returns The tool context's `fastSearch`.
 */
export function kesherdCodeSearch(options: () => KesherdSearchOptions): FastSearch {
  return async ({ root, pattern, glob, prefix, limit }, signal) => {
    const o = options();
    const rust = o.enabled && limit >= 1 && limit <= MAX_LIMIT ? rustPattern(pattern) : undefined;
    if (rust === undefined) return undefined;
    return askHits("/v1/code-search", { root, pattern: rust, ...(glob ? { glob } : {}), ...(prefix ? { prefix } : {}), limit: String(limit) }, isKesherdCodeSearch, o, signal);
  };
}

/**
 * The agent's `code_map`, `find_symbol` and `find_assets` done by kesherd (`GET /v1/code-intel`), which reads the project outside
 * this process. Answers undefined when the setting is off or kesherd cannot answer; the tool then reads in TypeScript.
 *
 * @param options - Whether and where kesherd runs, read at each call.
 * @returns The tool context's `fastCodeIntel`.
 */
export function kesherdCodeIntel(options: () => KesherdSearchOptions): FastCodeIntel {
  return async ({ tool, root, under, query }, signal) => {
    const o = options();
    if (!o.enabled) return undefined;
    return (await ask("/v1/code-intel", { tool, root, ...(under ? { under } : {}), query }, isKesherdCodeIntel, o, signal))?.output;
  };
}

/**
 * Gives the `search`, `code_map`, `find_symbol` and `find_assets` tools their kesherd engines; other tools are returned as they are.
 *
 * @param tool - Any agent tool.
 * @param fast - From {@link kesherdCodeSearch}.
 * @param intel - From {@link kesherdCodeIntel}.
 * @returns The tool.
 */
export function withFastSearch(tool: AgentTool, fast: FastSearch, intel?: FastCodeIntel): AgentTool {
  const name = tool.spec.name;
  if (name === "search") return { ...tool, run: (input, ctx) => tool.run(input, { ...ctx, fastSearch: fast }) };
  if (intel && (name === "code_map" || name === "find_symbol" || name === "find_assets")) return { ...tool, run: (input, ctx) => tool.run(input, { ...ctx, fastCodeIntel: intel }) };
  return tool;
}

/**
 * {@link searchFolder}, done by kesherd when it is on and answers. The hits and their order are the same; only when
 * there are more than `limit` hits (or more files than one search reads) may the two keep different ones, because
 * kesherd visits names in byte order.
 *
 * @param root - The folder (a full path).
 * @param query - The text to find (at least 2 characters).
 * @param kesherd - Whether and where kesherd runs.
 * @param limit - The most hits to return.
 * @returns The hits, file by file in name order.
 */
export async function searchFolderFast(root: string, query: string, kesherd: KesherdSearchOptions, limit = 200): Promise<SearchHit[]> {
  const ask = kesherd.enabled && query.length >= 2 && limit >= 1 && limit <= MAX_LIMIT;
  return (ask ? await askHits("/v1/folder-search", { root, text: query, limit: String(limit) }, isKesherdFolderSearch, kesherd) : undefined) ?? searchFolder(root, query, limit);
}
