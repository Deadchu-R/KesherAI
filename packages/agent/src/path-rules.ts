import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { sanitizeInstructionText } from "@kesher/shared";
import { globToRegExp } from "./workspace.js";

/**
 * Path-scoped project rules: Markdown files whose front-matter has `paths:` (globs relative to the project). A rule
 * is not in the system prompt (which stays the same for the prompt cache); it is added once, to the result of the
 * first file tool call in a session that touches a matching path. So AGENTS.md keeps only what applies everywhere,
 * and a folder's or a language's rules cost tokens only in sessions that work there.
 *
 * Read from `.kesher/rules`, `.claude/rules` and `docs/rules` in the project. A file there without `paths:` in its
 * front-matter is not a rule (a `docs/rules` folder may hold other documents) and is skipped.
 */

/** The folders, relative to the project, that hold path-scoped rules. */
export const RULE_DIRS = [".kesher/rules", ".claude/rules", "docs/rules"] as const;

/** One path-scoped rule. */
export interface PathRule {
  /** Its file, relative to the project (with `/`). */
  file: string;
  /** The globs it applies to. */
  paths: string[];
  /** Its text, without the front-matter. */
  body: string;
  /** What hidden characters were removed from it (r-20261205-279), or absent when it was clean. */
  warning?: string;
}

/**
 * Reads a rule file's `paths:` front-matter: a YAML list (`- "apps/web/**"` lines), an inline list
 * (`["a/**", "b/**"]`) or comma-separated globs.
 *
 * @param text - The file's text.
 * @returns The globs and the body, or undefined when the file has no `paths:`.
 */
export function parseRule(text: string): { paths: string[]; body: string } | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return undefined;
  const lines = m[1]!.split(/\r?\n/);
  const at = lines.findIndex((l) => /^paths\s*:/.test(l));
  if (at < 0) return undefined;
  const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, "").trim();
  const inline = lines[at]!.replace(/^paths\s*:/, "").trim();
  let paths: string[];
  if (inline) paths = inline.replace(/^\[|\]$/g, "").split(",").map(unquote);
  else {
    paths = [];
    for (const l of lines.slice(at + 1)) {
      const item = /^\s*-\s+(.+)$/.exec(l);
      if (!item) break;
      paths.push(unquote(item[1]!));
    }
  }
  paths = paths.filter(Boolean);
  return paths.length ? { paths, body: text.slice(m[0].length).trim() } : undefined;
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
    const names = (await readdir(join(workspace, dir)).catch(() => [] as string[])).filter((n) => n.toLowerCase().endsWith(".md")).sort();
    for (const name of names) {
      const file = `${dir}/${name}`;
      const clean = sanitizeInstructionText(await readFile(join(workspace, dir, name), "utf8").catch(() => ""), file);
      const rule = parseRule(clean.text.slice(0, 20_000));
      if (!rule) continue;
      if (clean.warning) console.warn(`[agent] ${clean.warning}`);
      rules.push({ file, ...rule, ...(clean.warning ? { warning: clean.warning } : {}) });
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
      .then((list) => list.map((r) => ({ ...r, res: r.paths.map(globToRegExp) })))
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
