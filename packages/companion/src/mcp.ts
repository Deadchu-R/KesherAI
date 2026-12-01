/**
 * The MCP-style endpoint: JSON-RPC 2.0 (initialize, ping, tools/list, tools/call) so Claude, or any MCP client, can
 * call "open / update / repair KesherAI" while KesherAI itself is down. Pure: it turns a request into an answer and
 * runs commands through the handler it is given.
 */
import type { CommandResult } from "./types.js";

/** The tools Claude sees: one per command that makes sense from outside. */
export const MCP_TOOLS = [
  { name: "kesher_status", command: "status", description: "Is KesherAI running and answering, its version, free space on the system drive, the update state and the watchdog." },
  { name: "kesher_open", command: "open", description: "Open KesherAI (starts it, or brings its window up when it already runs)." },
  { name: "kesher_start", command: "start", description: "Start KesherAI if it is not running." },
  { name: "kesher_stop", command: "stop", description: "Close KesherAI. The watchdog leaves it closed until it is started again." },
  { name: "kesher_restart", command: "restart", description: "Close KesherAI and start it again." },
  { name: "kesher_repair", command: "repair", description: "Fix KesherAI: start it when it is down, restart it when it runs but does not answer, leave it alone when healthy." },
  { name: "kesher_update", command: "update", description: "Install the latest KesherAI update (checks free space and the installer's checksum first)." },
] as const;

/** What the endpoint needs: the command runner. */
export type RunCommand = (name: string, arg?: unknown) => Promise<CommandResult>;

/** A JSON-RPC answer, or undefined for a notification (the server then answers 202 with no body). */
export type RpcAnswer = { jsonrpc: "2.0"; id: unknown; result?: unknown; error?: { code: number; message: string } } | undefined;

/**
 * Answers one JSON-RPC message.
 *
 * @param msg - The parsed request body.
 * @param run - Runs a Companion command.
 * @param version - The Companion's version (for `initialize`).
 */
export async function mcpHandle(msg: unknown, run: RunCommand, version: string): Promise<RpcAnswer> {
  const m = (typeof msg === "object" && msg !== null ? msg : {}) as { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } };
  const id = m.id ?? null;
  const ok = (result: unknown): RpcAnswer => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string): RpcAnswer => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (typeof m.method !== "string") return err(-32600, "Invalid request.");
  // A notification has no id and gets no answer.
  if (m.id === undefined) return undefined;
  switch (m.method) {
    case "initialize":
      return ok({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "kesher-companion", version } });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: "object", properties: {}, additionalProperties: false } })) });
    case "tools/call": {
      const tool = MCP_TOOLS.find((t) => t.name === m.params?.name);
      if (!tool) return err(-32602, "Unknown tool.");
      const r = await run(tool.command);
      const text = `${r.say.en} / ${r.say.he}${r.status ? `\n${JSON.stringify(r.status)}` : ""}`;
      return ok({ content: [{ type: "text", text }], isError: !r.ok });
    }
    default:
      return err(-32601, "Method not found.");
  }
}
