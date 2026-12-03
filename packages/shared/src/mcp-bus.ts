/**
 * Unified in-process MCP server/client bus (implementation).
 *
 * The contract lives in mcp-bus.interface.ts so dependents can type against
 * it without pulling in the singleton. This module provides the default
 * process-wide instance used by KesherAI's own modules and external plugins.
 */

import type { IMcpBus, McpContent, McpModule, McpTool } from "./mcp-bus.interface.js";

export type { McpContent, McpModule, McpTool, McpToolSpec } from "./mcp-bus.interface.js";

class Bus implements IMcpBus {
  private readonly modules = new Map<string, McpModule>();

  register(m: McpModule): void {
    this.modules.set(m.id, m);
  }

  unregister(id: string): void {
    this.modules.delete(id);
  }

  listTools(): McpTool[] {
    const out: McpTool[] = [];
    for (const m of this.modules.values()) out.push(...m.tools());
    return out;
  }

  findTool(name: string): McpTool | undefined {
    for (const m of this.modules.values()) {
      const t = m.tools().find((x) => x.spec.name === name);
      if (t) return t;
    }
    return undefined;
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpContent[]> {
    const t = this.findTool(name);
    if (!t) throw new Error(`Unknown MCP tool: ${name}`);
    return t.run(args, signal);
  }
}

/** Singleton bus shared across the process. */
let instance: IMcpBus | undefined;

/** Get (or create) the process-wide MCP bus. */
export function getMcpBus(): IMcpBus {
  return (instance ??= new Bus());
}

/** Replace the bus (tests only). */
export function setMcpBusForTest(b: IMcpBus): void {
  instance = b;
}