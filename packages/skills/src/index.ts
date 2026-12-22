/**
 * `@kesher/skills` — discover and load `SKILL.md` skills.
 *
 * @packageDocumentation
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** A skill's summary — what models see before choosing to load it. */
export interface SkillSummary {
  /** From the frontmatter `name`; falls back to the folder name. */
  name: string;
  /** From the frontmatter `description`. Models choose skills by this text. */
  description: string;
  /** Absolute path of the skill folder. */
  dir: string;
  /** Any other frontmatter keys, kept as strings. */
  meta: Record<string, string>;
}

/** Strips one pair of matching outer quotes. */
function unquote(value: string): string {
  return value.replace(/^(["'])([\s\S]*)\1$/, "$2");
}

/**
 * Splits a `SKILL.md` into frontmatter and body. Tolerant of what real skill
 * files contain: a byte-order mark, blank lines before the first fence, CRLF,
 * `---` fences with trailing spaces, upper-case keys (stored lower-case),
 * quoted or unquoted values, YAML block scalars (`description: >` or `|`) and
 * indented continuation lines. Lines it does not understand are skipped, never
 * thrown on.
 *
 * @param text - Full file contents.
 * @returns Frontmatter keys and the Markdown body.
 */
export function parseSkillMarkdown(text: string): { frontmatter: Record<string, string>; body: string } {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const match = /^(?:[ \t]*\r?\n)*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!match) return { frontmatter: {}, body: text };
  const frontmatter: Record<string, string> = {};
  let key: string | undefined;
  let block: "|" | ">" | undefined;
  let parts: string[] = [];
  const flush = (): void => {
    if (key === undefined) return;
    const joined = block === "|" ? parts.join("\n") : parts.join(" ");
    frontmatter[key] = unquote(joined.trim());
  };
  for (const line of match[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
    if (kv) {
      flush();
      key = kv[1]!.toLowerCase();
      const value = (kv[2] ?? "").trim();
      const scalar = /^([|>])[+-]?$/.exec(value);
      block = scalar ? (scalar[1] as "|" | ">") : undefined;
      parts = scalar || !value ? [] : [value];
    } else if (key !== undefined && /^\s+\S/.test(line)) {
      parts.push(line.trim());
    } else if (key !== undefined && !line.trim() && block === "|") {
      parts.push("");
    }
  }
  flush();
  return { frontmatter, body: (match[2] ?? "").trim() };
}

/** Limits for {@link discoverSkills}: skill folders can be nested, but the walk stays bounded. */
export interface DiscoverOptions {
  /** How many folder levels below a root are searched for a `SKILL.md` (default 3; 1 = direct children only). */
  maxDepth?: number;
  /** How many folders are opened in total across all roots (default 400). */
  maxDirs?: number;
  /** Largest `SKILL.md` read, in bytes (default 256 KiB); bigger ones are skipped. */
  maxFileBytes?: number;
}

/** Folders never walked into while looking for skills. */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "target", "coverage", "__pycache__", ".venv", "venv"]);

/**
 * Lists the skills in one or more folders. A skill is a folder with a
 * `SKILL.md`; folders below a root are searched breadth-first up to
 * `maxDepth` levels and `maxDirs` folders in total, and a skill folder's own
 * sub-folders are not searched (they hold its resources). Folders that do not
 * exist are skipped; a `SKILL.md` without a description, unreadable or too big
 * is skipped too. Only the frontmatter is kept: bodies are loaded later with
 * {@link loadSkillBody} (progressive disclosure).
 *
 * @param roots - Folders whose sub-folders are skills.
 * @param options - Traversal limits.
 * @returns Skill summaries, sorted by name. On a name clash the first root wins.
 */
export async function discoverSkills(roots: string[], options: DiscoverOptions = {}): Promise<SkillSummary[]> {
  const maxDepth = Math.max(1, options.maxDepth ?? 3);
  let budget = Math.max(1, options.maxDirs ?? 400);
  const maxFileBytes = options.maxFileBytes ?? 256 * 1024;
  const byName = new Map<string, SkillSummary>();
  for (const root of roots) {
    let level: string[] = [root];
    for (let depth = 0; depth < maxDepth && level.length; depth++) {
      const next: string[] = [];
      for (const parent of level) {
        if (budget <= 0) break;
        budget--;
        const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
          const dir = join(parent, entry.name);
          const file = join(dir, "SKILL.md");
          const size = await stat(file).then((s) => (s.isFile() ? s.size : -1)).catch(() => -1);
          if (size < 0) {
            next.push(dir);
            continue;
          }
          if (size > maxFileBytes) continue;
          const text = await readFile(file, "utf8").catch(() => undefined);
          if (text === undefined) continue;
          const { frontmatter } = parseSkillMarkdown(text);
          const { name: rawName, description = "", ...meta } = frontmatter;
          const name = rawName || entry.name;
          if (!description || byName.has(name)) continue;
          byName.set(name, { name, description, dir, meta });
        }
      }
      level = next;
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Loads a skill's instructions, to put into a model's context once it has
 * chosen the skill.
 *
 * @param skill - A summary from {@link discoverSkills}.
 * @returns The Markdown body of its `SKILL.md`, without frontmatter.
 */
export async function loadSkillBody(skill: SkillSummary): Promise<string> {
  return parseSkillMarkdown(await readFile(join(skill.dir, "SKILL.md"), "utf8")).body;
}

/**
 * Formats skill summaries as a system-prompt section, the way KesherAI tells a
 * model which skills exist.
 *
 * Only the compact metadata goes in (one line per skill, name and a shortened
 * description); bodies stay on disk until the model asks for one.
 *
 * @param skills - Summaries to list.
 * @param options - `maxSkills` (default 60) caps the lines, `maxDescription` (default 200) the characters per description.
 * @returns Markdown text, or an empty string when there are no skills.
 */
export function skillsPromptSection(skills: SkillSummary[], options: { maxSkills?: number; maxDescription?: number } = {}): string {
  if (skills.length === 0) return "";
  const maxSkills = Math.max(1, options.maxSkills ?? 60);
  const maxDescription = Math.max(20, options.maxDescription ?? 200);
  const lines = skills.slice(0, maxSkills).map((s) => `- ${s.name}: ${compactDescription(s.description, maxDescription)}`);
  if (skills.length > maxSkills) lines.push(`- (${skills.length - maxSkills} more skills not listed)`);
  return `Available skills (ask to load one by name when it fits the task):\n${lines.join("\n")}`;
}

/** One line, collapsed whitespace, cut at a word boundary with an ellipsis when too long. */
function compactDescription(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
