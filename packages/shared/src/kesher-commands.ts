/** How much a command may do: `read` only looks, `write` changes files or state, `exec` runs programs. */
export type KesherCommandTier = "read" | "write" | "exec";

/** One command in the shared registry (the Rust side is `apps/kesherd/crates/kesher-core/src/commands.rs`). */
export interface KesherCommandSpec {
  /** The command ID, for example `kesher.health`. */
  id: string;
  /** One line for `describe_command`. */
  doc: string;
  /** The args schema (a JSON-Schema-like object). */
  args: Record<string, unknown>;
  tier: KesherCommandTier;
  /** True when the command may run with no desktop window open (headless MCP). */
  headless: boolean;
}

/** The compact MCP meta-tools; every command goes through these, so the CLI, desktop UI and MCP share one handler. */
export const KESHER_META_TOOLS = ["describe_command", "execute", "batch"] as const;
/** The name of one meta-tool. */
export type KesherMetaTool = (typeof KESHER_META_TOOLS)[number];

/** A call to `execute`. */
export interface KesherExecuteCall {
  id: string;
  args?: Record<string, unknown>;
}

/** A call to `batch`: calls run in order; a failure does not stop the rest. */
export interface KesherBatchCall {
  calls: KesherExecuteCall[];
}

const TIER_ORDER: readonly KesherCommandTier[] = ["read", "write", "exec"];

/** True when `tier` is allowed under the highest tier `allow`. */
export function kesherTierAllowed(tier: KesherCommandTier, allow: KesherCommandTier): boolean {
  return TIER_ORDER.indexOf(tier) <= TIER_ORDER.indexOf(allow);
}
