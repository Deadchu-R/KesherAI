/**
 * `@kesher/skills` — discover and load `SKILL.md` skills.
 *
 * @packageDocumentation
 */
import { open, readdir, readFile, stat } from "node:fs/promises";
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

/** The skill budget: a bigger `SKILL.md` is refused (about 16k tokens in one step; longer text goes in the skill's other files). */
export const MAX_SKILL_BYTES = 64 * 1024;
/** The longest description: every skill's description is in every prompt. */
export const MAX_DESCRIPTION_CHARS = 1024;
/** What discovery reads of a `SKILL.md`: the frontmatter only, so instructions stay on disk until a model asks. */
const HEAD_BYTES = 8 * 1024;

/**
 * Why a `SKILL.md` is over the budget, or undefined when it is within it.
 *
 * @param text - Full file contents.
 */
export function skillBudgetProblem(text: string): string | undefined {
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_SKILL_BYTES) return `SKILL.md is ${Math.ceil(bytes / 1024)} KB; the limit is ${MAX_SKILL_BYTES / 1024} KB. Move long text into other files in the skill's folder.`;
  const length = parseSkillMarkdown(text).frontmatter.description?.length ?? 0;
  if (length > MAX_DESCRIPTION_CHARS) return `The description is ${length} characters; the limit is ${MAX_DESCRIPTION_CHARS}.`;
  return undefined;
}

/** Oversized files already warned about (discovery runs again every few seconds). */
const warned = new Set<string>();

/** The first {@link HEAD_BYTES} of a skill file, or undefined when it is missing or over the budget. */
async function readHead(file: string): Promise<string | undefined> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return undefined;
  if (info.size > MAX_SKILL_BYTES) {
    if (!warned.has(file)) console.warn(`[skills] skipped ${file}: over ${MAX_SKILL_BYTES / 1024} KB`);
    warned.add(file);
    return undefined;
  }
  const handle = await open(file, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const buffer = Buffer.alloc(Math.min(info.size, HEAD_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Splits a `SKILL.md` into frontmatter and body. Supports the simple
 * `key: value` YAML that skills use (quoted or not, one line per key).
 *
 * @param text - Full file contents.
 * @returns Frontmatter keys and the Markdown body.
 */
export function parseSkillMarkdown(text: string): { frontmatter: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { frontmatter: {}, body: text };
  const frontmatter: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    frontmatter[kv[1]!] = kv[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { frontmatter, body: match[2]!.trim() };
}

/**
 * Lists the skills in one or more folders. Folders that do not exist are
 * skipped; a skill folder without a valid `SKILL.md`, or with one over {@link MAX_SKILL_BYTES}, is skipped too. Only the
 * frontmatter is read (the body loads with {@link loadSkillBody}), and a longer description is cut.
 *
 * @param roots - Folders whose sub-folders are skills.
 * @returns Skill summaries, sorted by name. On a name clash the first root wins.
 */
export async function discoverSkills(roots: string[]): Promise<SkillSummary[]> {
  const byName = new Map<string, SkillSummary>();
  for (const root of roots) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(root, entry.name);
      const text = await readHead(join(dir, "SKILL.md"));
      if (text === undefined) continue;
      const { frontmatter } = parseSkillMarkdown(text);
      const { name: given, description = "", ...meta } = frontmatter;
      const name = given || entry.name; // an empty `name:` is no name
      if (!description || byName.has(name)) continue;
      byName.set(name, { name, description: description.slice(0, MAX_DESCRIPTION_CHARS), dir, meta });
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
 * @throws Error when the file is over {@link MAX_SKILL_BYTES} (it may have grown since discovery).
 */
export async function loadSkillBody(skill: SkillSummary): Promise<string> {
  const file = join(skill.dir, "SKILL.md");
  if ((await stat(file)).size > MAX_SKILL_BYTES) throw new Error(`The skill ${skill.name} is over ${MAX_SKILL_BYTES / 1024} KB and was not loaded.`);
  return parseSkillMarkdown(await readFile(file, "utf8")).body;
}

/**
 * Formats skill summaries as a system-prompt section, the way KesherAI tells a
 * model which skills exist.
 *
 * @param skills - Summaries to list.
 * @returns Markdown text, or an empty string when there are no skills.
 */
export function skillsPromptSection(skills: SkillSummary[]): string {
  if (skills.length === 0) return "";
  const lines = skills.map((s) => `- ${s.name}: ${s.description}`);
  return `Available skills (ask to load one by name when it fits the task):\n${lines.join("\n")}`;
}
