/**
 * ACP server interface: exposes the agent loader's project context (AGENTS.md, path-scoped rules, SKILL.md
 * definitions) to external editors over the Agent Client Protocol. External editors (Zed, JetBrains, VS Code)
 * connect as ACP clients and receive the same project instructions KesherAI's own agent sees, so they work
 * with the same rules without duplicating the loader logic.
 *
 * This is a *server* (the agent package acts as the host); `packages/core/src/acp.ts` is a *client* that
 * connects to outside agents like `agy acp`. The two are independent: this module lets KesherAI be the
 * agent an external editor talks to, while acp.ts lets KesherAI talk to someone else's agent.
 *
 * @packageDocumentation
 */
import { open } from "node:fs/promises";
import { join } from "node:path";
import { loadPathRules, type PathRule } from "./path-rules.js";
import { sanitizeInstructionText } from "@kesher/shared";
import { readProjectGuide } from "./prompt.js";

/** A skill summary exposed to ACP clients (same shape as `@kesher/skills` but without the folder path). */
export interface AcpSkillSummary {
  name: string;
  description: string;
}

/** The project context an ACP client receives at session start. */
export interface AcpProjectContext {
  /** The workspace folder the context was read from. */
  workspace: string;
  /** AGENTS.md / CLAUDE.md content, or undefined when none exists. */
  agentsMd: string | undefined;
  /** Path-scoped rules that apply in this workspace. */
  pathRules: PathRule[];
  /** SKILL.md summaries discovered in the workspace's skill roots. */
  skills: AcpSkillSummary[];
}

/** Options for {@link readAcpProjectContext}. */
export interface AcpServerOptions {
  /** Extra folders to search for SKILL.md skills (in addition to the workspace's docs/skills). */
  extraSkillRoots?: string[];
}

/**
 * Reads the project context an ACP server exposes: AGENTS.md, path-scoped rules and SKILL.md definitions.
 * Pure reads, no side effects; safe to call on every session/new.
 *
 * @param workspace - The project folder.
 * @param opts - Optional extra skill roots.
 * @returns The context, with empty arrays / undefined when nothing is found.
 */
export async function readAcpProjectContext(workspace: string, opts: AcpServerOptions = {}): Promise<AcpProjectContext> {
  const [agentsMd, pathRules, skills] = await Promise.all([
    readProjectGuide(workspace),
    loadPathRules(workspace).catch(() => [] as PathRule[]),
    discoverWorkspaceSkills(workspace, opts.extraSkillRoots ?? []).catch(() => [] as AcpSkillSummary[]),
  ]);
  return { workspace, agentsMd, pathRules, skills };
}

/** How much of a SKILL.md is read for its frontmatter (bytes from its start). */
export const SKILL_HEAD_BYTES = 64 * 1024;

/**
 * Reads at most the first `max` bytes of a file as UTF-8 (a character cut at the end becomes U+FFFD).
 *
 * @param path - The file.
 * @param max - The most bytes to read.
 * @returns The text.
 */
export async function readHead(path: string, max: number): Promise<string> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fh.close();
  }
}

/**
 * Discovers SKILL.md skills in the workspace's conventional skill folders plus any extra roots. Mirrors
 * `@kesher/skills.discoverSkills` but returns only the summary fields an ACP client needs (no absolute
 * paths, which would leak the host's layout).
 */
async function discoverWorkspaceSkills(workspace: string, extraRoots: string[]): Promise<AcpSkillSummary[]> {
  const roots = [...extraRoots, join(workspace, "docs", "skills"), join(workspace, ".claude", "skills")];
  const seen = new Map<string, AcpSkillSummary>();
  for (const root of roots) {
    const entries = await import("node:fs/promises").then((m) => m.readdir(root, { withFileTypes: true }).catch(() => []));
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Only the start is read: the frontmatter is at the top, and a huge SKILL.md must not be read whole.
      const text = await readHead(join(root, entry.name, "SKILL.md"), SKILL_HEAD_BYTES).catch(() => undefined);
      if (!text) continue;
      const fm = parseSimpleFrontmatter(sanitizeInstructionText(text, `${entry.name}/SKILL.md`).text);
      const name = fm.name || entry.name;
      const description = fm.description;
      if (!description || seen.has(name)) continue;
      seen.set(name, { name, description });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Minimal frontmatter parser for SKILL.md (key: value lines between --- fences). */
function parseSimpleFrontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    out[kv[1]!] = kv[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}