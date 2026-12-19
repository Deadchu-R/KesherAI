/**
 * Toolset navigator (research CH-1, c-25 §1.2): with tool search on, the `more_tools` catalogue named every tool,
 * so a big MCP server (Unreal's toolsets, a Godot class browser, ~140 tools) still cost a line per tool on the first
 * turn. Now the tools of one server past {@link TOOLSET_MIN} are one line: "[Unreal] 140 tools: list them with
 * more_tools toolset". Listing gives names and one-line descriptions (no schemas); a schema enters the context only
 * when the model loads the tool by name. MCP tools carry their server's name as `[Name] ` at the start of their
 * description (core mcp.ts), which is what groups them.
 */

/** A server with more tools than this is shown as one toolset line in the catalogue. */
export const TOOLSET_MIN = 12;

/** What the navigator reads of a tool. */
export interface NavSpec {
  name: string;
  description: string;
}

/**
 * The toolset (MCP server name) a tool belongs to.
 *
 * @param description - The tool's description.
 * @returns The name in its leading `[Name] `, or undefined.
 */
export function toolsetOf(description: string): string | undefined {
  return /^\[([^\]\n]{1,60})\]\s/.exec(description)?.[1];
}

/** The first sentence of a description, without the toolset prefix, at most 90 characters. */
export function shortDescription(description: string): string {
  const d = description.replace(/^\[[^\]\n]{1,60}\]\s+/, "");
  return (d.split(/(?<=\.)\s/)[0] ?? d).slice(0, 90);
}

/**
 * The catalogue line of `more_tools`: small toolsets and tools of no toolset by name; big toolsets as one line each.
 *
 * @param tools - Every tool, sorted by name.
 * @param min - The size past which a toolset is folded (default {@link TOOLSET_MIN}).
 * @returns The catalogue text.
 */
export function catalogueText(tools: readonly NavSpec[], min = TOOLSET_MIN): string {
  const sizes = new Map<string, number>();
  for (const t of tools) {
    const set = toolsetOf(t.description);
    if (set) sizes.set(set, (sizes.get(set) ?? 0) + 1);
  }
  const big = new Set([...sizes].filter(([, n]) => n > min).map(([s]) => s));
  const lines = tools.filter((t) => !big.has(toolsetOf(t.description) ?? "")).map((t) => `${t.name} (${shortDescription(t.description)})`);
  const sets = [...big].sort().map((s) => `[${s}] ${sizes.get(s)} tools: call more_tools with toolset "${s}" to list them`);
  return [...lines, ...sets].join("; ");
}

/**
 * The tools of one toolset, by name and first sentence (no schemas), for `more_tools` with `toolset`.
 *
 * @param tools - Every tool.
 * @param toolset - The toolset's name (any case).
 * @param filter - Optional words; only tools whose name or description has one of them.
 * @returns The listing, or undefined when no toolset has that name.
 */
export function listToolset(tools: readonly NavSpec[], toolset: string, filter?: string): string | undefined {
  const want = toolset.trim().toLowerCase();
  const all = tools.filter((t) => toolsetOf(t.description)?.toLowerCase() === want);
  if (!all.length) return undefined;
  const words = (filter ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? all.filter((t) => words.some((w) => `${t.name} ${t.description}`.toLowerCase().includes(w))) : all;
  const head = `[${toolsetOf(all[0]!.description)}] ${hits.length} of ${all.length} tools. Load the ones you need with more_tools names (their full instructions come with the next step):`;
  return [head, ...hits.map((t) => `${t.name}: ${shortDescription(t.description)}`)].join("\n");
}
