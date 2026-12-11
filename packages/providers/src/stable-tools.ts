/**
 * A byte-stable tool list for the prompt cache (task r-20261203-32). Providers cache the start of a request (tools,
 * then system, then messages) by its exact bytes, so the same tools must serialize the same way on every call: in the
 * same order and with the same key order inside each schema. Tools arrive from many places (built-ins, MCP servers,
 * plugins, tool search), and an MCP server is free to list its tools, or a schema's keys, in another order each time.
 *
 * The agent already sorts its own list by name (`sortSpecs` in packages/agent/src/session.ts); doing it once more here
 * covers every other caller (chat tools, helpers, side jobs) at the one place the request body is built.
 *
 * Arrays keep their order: in a JSON schema an array's order means something (`required`, `enum`, `anyOf`).
 */

/**
 * A copy of a JSON value with every object's keys in sorted order, all the way down. Arrays keep their order.
 * Non-plain values (numbers, strings, booleans, null) come back as they are.
 *
 * @param value - Any JSON value (a tool's input schema).
 * @param depth - How deep this call is; past 64 levels the value is returned unchanged (a guard, schemas are shallow).
 * @returns The same value with sorted keys.
 */
export function sortKeysDeep<T>(value: T, depth = 0): T {
  if (depth > 64 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => sortKeysDeep(v, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value as Record<string, unknown>).sort()) out[k] = sortKeysDeep((value as Record<string, unknown>)[k], depth + 1);
  return out as T;
}

/**
 * Tools sorted by name (code-point order, the same on every machine and locale), each with its input schema's keys
 * sorted, so the tool part of the prompt is the same bytes whatever order the tools were gathered in.
 *
 * @param tools - The request's tools; not changed.
 * @returns A sorted copy.
 */
export function stableTools<T extends { name: string; inputSchema: unknown }>(tools: readonly T[]): T[] {
  return [...tools]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((t) => ({ ...t, inputSchema: sortKeysDeep(t.inputSchema) }));
}
