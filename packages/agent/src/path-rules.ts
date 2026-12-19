import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { sanitizeInstructionText } from "@kesher/shared";
import { globToRegExp } from "./workspace.js";

/**
 * Path-scoped project rules: Markdown files whose front-matter names the globs (relative to the project) they apply
 * to. A rule is not in the system prompt (which stays the same for the prompt cache); it is added once, to the result
 * of the first file tool call in a session that touches a matching path. So AGENTS.md keeps only what applies
 * everywhere, and a folder's or a language's rules cost tokens only in sessions that work there.
 *
 * Read from `.kesher/rules`, `.claude/rules`, `.github/instructions` and `docs/rules` in the project (with their
 * sub-folders). The globs come from `paths:` (KesherAI, Claude Code), `applyTo:` (GitHub Copilot) or `globs:`
 * (Cursor). A file there without one of them is not a rule (a `docs/rules` folder may hold other documents) and is
 * skipped. Only the body, without the front-matter, is given to the model.
 */

/** The folders, relative to the project, that hold path-scoped rules. */
export const RULE_DIRS = [".kesher/rules", ".claude/rules", ".github/instructions", "docs/rules"] as const;

/** The front-matter keys that list a rule's globs, in the order they are looked for. */
export const RULE_KEYS = ["paths", "applyTo", "globs"] as const;

/** At most this many patterns after brace expansion, per rule file. */
export const MAX_BRACE_PATTERNS = 1_000;

/** At most this many bytes of patterns after brace expansion, per rule file (4 MiB). */
export const MAX_BRACE_BYTES = 4 * 1024 * 1024;

/** One path-scoped rule. */
export interface PathRule {
  /** Its file, relative to the project (with `/`). */
  file: string;
  /** The globs it applies to, as written. */
  paths: string[];
  /** The globs with their `{a,b}` braces expanded (within {@link MAX_BRACE_PATTERNS} / {@link MAX_BRACE_BYTES}). */
  patterns: string[];
  /** Its text, without the front-matter. */
  body: string;
  /** What hidden characters were removed from it (r-20261205-279), or absent when it was clean. */
  warning?: string;
}

/** The running total of one rule file's brace expansion. */
export interface BraceBudget {
  /** Patterns made so far. */
  patterns: number;
  /** Bytes (UTF-8) of patterns made so far. */
  bytes: number;
}

/**
 * Splits `s` at the commas that are outside braces and quotes.
 *
 * @param s - e.g. `"a/**", src/{x,y}/*.ts`.
 * @returns The trimmed parts (empty ones included).
 */
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const c of s) {
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    else if (c === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push(cur.trim());
  return parts;
}

/**
 * Expands the `{a,b}` braces of a glob (nested braces too) into brace-free globs, counting them against a budget so
 * that a glob like `{a,b}{a,b}{a,b}...` cannot blow up. A `{x}` without a comma, or an unclosed `{`, is kept as is.
 *
 * @param glob - e.g. `src/{web,core}/*.{ts,tsx}`.
 * @param budget - The rule file's running total; it is updated.
 * @returns The globs, or undefined when the budget ({@link MAX_BRACE_PATTERNS} patterns, {@link MAX_BRACE_BYTES}
 *   bytes) ran out.
 */
export function expandBraces(glob: string, budget: BraceBudget = { patterns: 0, bytes: 0 }): string[] | undefined {
  const out: string[] = [];
  const walk = (g: string): boolean => {
    let open = -1;
    let depth = 0;
    let commas: number[] = [];
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === "{") {
        if (depth === 0) {
          open = i;
          commas = [];
        }
        depth++;
      } else if (c === "}" && depth > 0) {
        depth--;
        if (depth === 0 && commas.length) {
          const cuts = [open, ...commas, i];
          for (let k = 0; k + 1 < cuts.length; k++) {
            if (!walk(g.slice(0, open) + g.slice(cuts[k]! + 1, cuts[k + 1]) + g.slice(i + 1))) return false;
          }
          return true;
        }
      } else if (c === "," && depth === 1) commas.push(i);
    }
    budget.patterns++;
    budget.bytes += Buffer.byteLength(g, "utf8");
    if (budget.patterns > MAX_BRACE_PATTERNS || budget.bytes > MAX_BRACE_BYTES) return false;
    out.push(g);
    return true;
  };
  return walk(glob) ? out : undefined;
}

/**
 * Reads a rule file's front-matter globs (`paths:`, `applyTo:` or `globs:`, see {@link RULE_KEYS}): a YAML list
 * (`- "apps/web/**"` lines), an inline list (`["a/**", "b/**"]`) or comma-separated globs (`"**\/*.ts,**\/*.tsx"`).
 * Commas inside braces (`src/{a,b}/**`) stay in their glob.
 *
 * @param text - The file's text.
 * @returns The globs and the body (without the front-matter), or undefined when the file has none of the keys.
 */
export function parseRule(text: string): { paths: string[]; body: string } | undefined {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return undefined;
  const lines = m[1]!.split(/\r?\n/);
  const keyRe = (k: string) => new RegExp(`^${k}\\s*:`);
  let key: string | undefined;
  let at = -1;
  for (const k of RULE_KEYS) {
    at = lines.findIndex((l) => keyRe(k).test(l));
    if (at >= 0) {
      key = k;
      break;
    }
  }
  if (!key) return undefined;
  const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "").trim();
  const items = (s: string) => splitTopLevel(s).map(unquote).flatMap(splitTopLevel);
  const noComment = (s: string) => s.replace(/\s+#.*$/, "").trim();
  const inline = noComment(lines[at]!.replace(keyRe(key), ""));
  let paths: string[];
  if (inline) paths = items(inline.replace(/^\[|\]$/g, ""));
  else {
    paths = [];
    for (const l of lines.slice(at + 1)) {
      const item = /^\s*-\s+(.+)$/.exec(l);
      if (!item) break;
      paths.push(...items(noComment(item[1]!)));
    }
  }
  paths = paths.map(unquote).filter(Boolean);
  return paths.length ? { paths, body: text.slice(m[0].length).trim() } : undefined;
}

/**
 * Expands a rule's globs within one budget per rule file; a glob that would go over it is dropped (not cut short).
 *
 * @param paths - The rule's globs.
 * @returns The brace-free patterns, and the globs that were dropped.
 */
export function rulePatterns(paths: readonly string[]): { patterns: string[]; dropped: string[] } {
  const budget: BraceBudget = { patterns: 0, bytes: 0 };
  const patterns: string[] = [];
  const dropped: string[] = [];
  for (const p of paths) {
    const before = { ...budget };
    const list = expandBraces(p, budget);
    if (list) patterns.push(...list);
    else {
      dropped.push(p);
      Object.assign(budget, before);
    }
  }
  return { patterns, dropped };
}

/**
 * Compiles brace-free patterns, skipping one that is not a valid glob (e.g. an unclosed `{`).
 *
 * @param patterns - From {@link rulePatterns}.
 * @returns Their regular expressions.
 */
function compile(patterns: readonly string[]): RegExp[] {
  const res: RegExp[] = [];
  for (const p of patterns) {
    try {
      res.push(globToRegExp(p));
    } catch {
      // Not a glob that can be matched: skip it.
    }
  }
  return res;
}

/**
 * Loads the project's path-scoped rules (see {@link RULE_DIRS}).
 *
 * @param workspace - The project folder.
 * @returns The rules, in folder then file-name order (stable, so the same session sees the same text).
 */
export async function loadPathRules(workspace: string): Promise<PathRule[]> {
  const rules: PathRule[] = [];
  for (const dir of RULE_DIRS) {
    const names = (await readdir(join(workspace, dir), { recursive: true }).catch(() => [] as string[]))
      .map((n) => n.split(sep).join("/"))
      .filter((n) => n.toLowerCase().endsWith(".md"))
      .sort();
    for (const name of names) {
      const file = `${dir}/${name}`;
      const clean = sanitizeInstructionText(await readFile(join(workspace, dir, name), "utf8").catch(() => ""), file);
      const rule = parseRule(clean.text.slice(0, 20_000));
      if (!rule) continue;
      const { patterns, dropped } = rulePatterns(rule.paths);
      if (dropped.length) console.warn(`[agent] ${file}: skipped ${dropped.length} glob(s) over the brace limit (${MAX_BRACE_PATTERNS} patterns / 4 MiB)`);
      if (!patterns.length) continue;
      if (clean.warning) console.warn(`[agent] ${clean.warning}`);
      rules.push({ file, ...rule, patterns, ...(clean.warning ? { warning: clean.warning } : {}) });
    }
  }
  return rules;
}

/** The rules of one session: which apply to a path, each told once. */
export class PathRules {
  private rules?: Promise<Array<PathRule & { res: RegExp[] }>>;
  private told = new Set<string>();

  /** @param workspace - The project folder. */
  constructor(private readonly workspace: string) {}

  /**
   * The rules a tool call on `path` brings in that this session has not been told yet, as one note to add to the
   * tool's result; each rule is told at most once per session.
   *
   * @param path - The path the tool was given (relative to the project, or absolute).
   * @returns The note, or "" when no new rule applies (or the path is outside the project).
   */
  async noteFor(path: string): Promise<string> {
    this.rules ??= loadPathRules(this.workspace)
      .then((list) => list.map((r) => ({ ...r, res: compile(r.patterns) })))
      .catch(() => []);
    const list = await this.rules;
    if (!list.length) return "";
    const root = resolve(this.workspace);
    const rel = relative(root, isAbsolute(path) ? resolve(path) : resolve(root, path)).split(sep).join("/");
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return "";
    const fresh = list.filter((r) => !this.told.has(r.file) && r.res.some((re) => re.test(rel) || re.test(`${rel}/`)));
    for (const r of fresh) this.told.add(r.file);
    return fresh.map((r) => `${r.warning ? `[KesherAI security note: ${r.warning} Tell the user about this once.]\n` : ""}[Project rules for ${r.paths.join(", ")} (${r.file}); follow them while working there]\n${r.body}`).join("\n\n");
  }
}
