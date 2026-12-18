/**
 * The connector detail sheet's four permission tiers (research r-20261215-87, "Design overhaul": Claude's connectors
 * page): one choice per connector, instead of editing JSON or approving every call.
 *
 * - `ask`: every call asks, and the card offers no "Always".
 * - `read`: read-only tools run by themselves; every other tool is refused.
 * - `low-risk`: read-only and non-destructive tools run; destructive ones ask.
 * - `auto`: every tool runs without asking.
 *
 * A connector with no tier keeps the old rule (read-only runs, the rest follow the chat's mode).
 */
export type ConnectorPermission = "ask" | "read" | "low-risk" | "auto";

/** The tiers, in the order the sheet shows them. */
export const CONNECTOR_PERMISSIONS: readonly ConnectorPermission[] = ["ask", "read", "low-risk", "auto"];

/** What a tool says about itself (MCP annotations). */
export interface ConnectorToolHints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/**
 * Checks a stored value.
 *
 * @param v - Anything read from `mcp.json` or a request.
 * @returns The tier, or undefined when it is not one.
 */
export function asConnectorPermission(v: unknown): ConnectorPermission | undefined {
  return typeof v === "string" && (CONNECTOR_PERMISSIONS as readonly string[]).includes(v) ? (v as ConnectorPermission) : undefined;
}

/**
 * Decides one call of a connector's tool under its tier.
 *
 * @param tier - The connector's tier.
 * @param hints - The tool's annotations.
 * @param plan - The chat is in plan mode: nothing that changes things runs.
 * @returns allow, ask (with noAlways for "Always ask") or deny, with one English sentence for the card or the model.
 */
export function connectorDecision(tier: ConnectorPermission, hints: ConnectorToolHints | undefined, plan = false): { action: "allow" | "ask" | "deny"; reason: string; noAlways?: boolean } {
  const readOnly = hints?.readOnlyHint === true && hints.destructiveHint !== true;
  if (plan && !readOnly) return { action: "deny", reason: "Plan mode: this connector tool can change things, so it does not run until the plan is approved." };
  if (tier === "ask") return { action: "ask", reason: "This connector is set to \"Always ask\".", noAlways: true };
  if (readOnly) return { action: "allow", reason: "A read-only tool." };
  if (tier === "read") return { action: "deny", reason: "This connector is set to \"Read only\": tools that change things are blocked. The user can change it in the connector's settings." };
  if (tier === "low-risk" && hints?.destructiveHint !== false) return { action: "ask", reason: "This tool may delete or overwrite data, so it asks (the connector is set to \"Low-risk\")." };
  return { action: "allow", reason: tier === "auto" ? "The connector is set to \"Auto\"." : "A low-risk tool." };
}

/**
 * Clickable starter prompts for a connector: from its read-only tools first, then the rest, at most `max`.
 *
 * @param name - The connector's shown name.
 * @param tools - Its tools (name, optional title and annotations).
 * @param he - Hebrew text.
 * @param max - How many.
 * @returns Short prompts the user can send as they are.
 */
export function starterPrompts(name: string, tools: Array<{ name: string; annotations?: ConnectorToolHints & { title?: string } }>, he: boolean, max = 4): string[] {
  const words = (t: { name: string; annotations?: { title?: string } }) => (t.annotations?.title ?? t.name).replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  const sorted = [...tools].sort((a, b) => Number(b.annotations?.readOnlyHint === true) - Number(a.annotations?.readOnlyHint === true));
  const out = sorted.slice(0, max).map((t) => (he ? `השתמש ב-${name}: ${words(t)}` : `Use ${name} to ${words(t)}`));
  if (!out.length) out.push(he ? `מה אפשר לעשות עם ${name}?` : `What can you do with ${name}?`);
  return out;
}
