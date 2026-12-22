import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpTool } from "./mcp.js";

/** A name made safe as one path part. */
function part(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_") || "_";
}

/**
 * Where a tool's schema is kept: `<root>/mcp/<server>/<tool>.json`.
 *
 * @param root - The folder beside `mcp.json`.
 * @param serverId - The server.
 * @param tool - The tool's own name.
 * @returns The file path.
 */
export function schemaFile(root: string, serverId: string, tool: string): string {
  return join(root, "mcp", part(serverId), `${part(tool)}.json`);
}

/**
 * Writes each tool's input schema to its own file (best effort: a failed write only means the schema stays in memory).
 *
 * @param root - The folder beside `mcp.json`.
 * @param serverId - The server.
 * @param tools - Its tools.
 */
export async function saveSchemas(root: string, serverId: string, tools: McpTool[]): Promise<void> {
  try {
    await mkdir(join(root, "mcp", part(serverId)), { recursive: true });
    await Promise.all(tools.filter((t) => t.inputSchema).map((t) => writeFile(schemaFile(root, serverId, t.name), JSON.stringify(t.inputSchema), "utf8")));
  } catch {
    /* the in-memory schema is used */
  }
}

/**
 * A loader that reads a tool's schema from disk the first time it is asked for, then keeps it.
 * Falls back to the schema in memory when the file is missing or broken.
 *
 * @param root - The folder beside `mcp.json`.
 * @param serverId - The server.
 * @param tool - The tool.
 * @returns A function giving the schema.
 */
export function lazySchema(root: string, serverId: string, tool: McpTool): () => Record<string, unknown> | undefined {
  let memo: Record<string, unknown> | undefined;
  return () => {
    if (memo) return memo;
    try {
      memo = JSON.parse(readFileSync(schemaFile(root, serverId, tool.name), "utf8")) as Record<string, unknown>;
    } catch {
      memo = tool.inputSchema;
    }
    return memo;
  };
}
