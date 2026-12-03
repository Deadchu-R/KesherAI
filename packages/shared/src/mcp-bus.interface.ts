/**
 * Interface for the unified in-process MCP bus.
 *
 * Separated from the implementation so modules can depend on the contract
 * without pulling in the singleton or its internals.
 */

/** JSON-serialisable content block returned by an MCP tool. */
export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** Standard MCP tool descriptor (matches the Streamable HTTP schema). */
export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

/** An in-process MCP tool: spec + runner. */
export interface McpTool {
  spec: McpToolSpec;
  run(
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpContent[]>;
}

/** A named group of MCP tools (one per module / plugin). */
export interface McpModule {
  id: string;
  tools(): McpTool[];
}

/**
 * The bus contract: register modules, list every tool, call one by name.
 */
export interface IMcpBus {
  /** Add a module's tools. Idempotent: re-registering replaces the old set. */
  register(m: McpModule): void;
  /** Remove a module by id. */
  unregister(id: string): void;
  /** Every registered tool, flattened. */
  listTools(): McpTool[];
  /** Find one tool by name. */
  findTool(name: string): McpTool | undefined;
  /** Call a tool by name; throws if not found. */
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<McpContent[]>;
}