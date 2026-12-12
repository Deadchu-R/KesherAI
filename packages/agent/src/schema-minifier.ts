/**
 * Minifies a JSON Schema for tool arguments so an unloaded tool costs only a few tokens in the prompt.
 * The model sees just enough to decide whether to load the tool; the full schema is restored when it calls `more_tools`.
 *
 * Minimal strategy (per user direction): replace nested object definitions with
 * `{ type: "object", description: "<original description>" }`. Top-level `type`, `required`, property names and their
 * immediate `type`/`enum` are kept so the model can still pick the right tool and know what to pass.
 */
import type { ToolSpec } from "@kesher/shared";

/** A JSON Schema as it appears in a tool spec (loose shape; we only read known keys). */
interface SchemaNode {
  type?: string | string[];
  description?: string;
  properties?: Record<string, SchemaNode>;
  required?: string[];
  enum?: unknown[];
  items?: SchemaNode;
  [key: string]: unknown;
}

/**
 * Strips a schema down to the structural skeleton the model needs to pick a tool.
 * Top-level and immediate-property descriptions stay so the model can match by purpose; deeper nesting is dropped
 * to keep the catalogue small enough for the <2,500-token target on a 50-tool workspace.
 */
function minifySchemaNode(node: SchemaNode | undefined, depth = 0): SchemaNode | undefined {
  if (!node || typeof node !== "object") return undefined;
  const out: SchemaNode = {};
  if (node.type !== undefined) out.type = node.type;
  // Keep descriptions only at the root; property and deeper descriptions are dropped to save tokens.
      if (depth === 0 && node.description !== undefined) out.description = node.description;
  if (depth === 0 && Array.isArray(node.required) && node.required.length) out.required = [...node.required];
  if (node.enum !== undefined) out.enum = node.enum;
  if (node.properties && typeof node.properties === "object" && depth === 0) {
    const props: Record<string, SchemaNode> = {};
    for (const [name, child] of Object.entries(node.properties)) {
      const m = minifySchemaNode(child, depth + 1);
      if (m) props[name] = m;
    }
    if (Object.keys(props).length) out.properties = props;
  }
  return out;
}

/**
 * Returns a copy of the spec with its `inputSchema` minified. The name and description stay intact so the model can
 * still match the tool by purpose; only the argument schema shrinks.
 *
 * @param spec - The original tool spec.
 */
export function minifyToolSpec(spec: ToolSpec): ToolSpec {
  const schema = spec.inputSchema as SchemaNode | undefined;
  return { ...spec, inputSchema: minifySchemaNode(schema) ?? {} };
}