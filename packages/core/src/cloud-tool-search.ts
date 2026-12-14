/**
 * Tool search for cloud models too, when the tool list is big (task r-20261201-21, research CH-1). Local models
 * always get tool search (conversations.ts). A cloud model got every tool in full: with a big MCP server attached
 * (Unreal's toolsets, a Godot class browser) the first turn paid for every schema before the first word. Now, past
 * {@link CLOUD_TOOL_BUDGET} characters of tool specs, a cloud chat gets the same treatment: the everyday tools in
 * full, the rest by name in `more_tools`, each schema only once the model asks for it.
 */

/** Characters of tool specs (JSON) a cloud chat sends in full before tool search turns on (~12k tokens). */
export const CLOUD_TOOL_BUDGET = 48_000;

/** What this check reads of a tool: its spec as the model sees it. */
export interface SpecLike {
  spec: { name: string; description: string; inputSchema?: unknown };
}

/**
 * The size of the tool list as sent to the model.
 *
 * @param tools - The chat's tools.
 * @returns Characters of JSON.
 */
export function toolSpecChars(tools: readonly SpecLike[]): number {
  let n = 0;
  for (const t of tools) n += JSON.stringify(t.spec).length;
  return n;
}

/**
 * Whether a cloud chat should use tool search: on unless the setting is off, and only when its tools are bigger
 * than the budget (a small list costs less in full than the extra step of loading a tool).
 *
 * @param tools - The chat's tools.
 * @param setting - `toolSearch` from the settings (false turns tool search off everywhere).
 * @param budget - The budget in characters (default {@link CLOUD_TOOL_BUDGET}).
 * @returns Whether to send the tools through tool search.
 */
export function cloudNeedsToolSearch(tools: readonly SpecLike[], setting: boolean | undefined, budget = CLOUD_TOOL_BUDGET): boolean {
  return setting !== false && toolSpecChars(tools) > budget;
}
