/**
 * Minimal JSON-RPC 2.0 message types and helpers for the standalone daemon
 * (task r-20261205-269). Dependency-free, mirroring the style of
 * `packages/companion/src/mcp.ts` and `packages/core/src/mcp-transports.ts`.
 */

/** One JSON-RPC request (has a method). */
export interface RpcRequest {
  jsonrpc: "2.0";
  id: string | number | null;
  method: string;
  params?: unknown;
}

/** One JSON-RPC answer: a result, or a coded error. */
export type RpcAnswer =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const ok = (id: RpcRequest["id"], result: unknown): RpcAnswer => ({ jsonrpc: "2.0", id, result });
const err = (id: RpcRequest["id"], code: number, message: string): RpcAnswer => ({ jsonrpc: "2.0", id, error: { code, message } });

/** A handler for one JSON-RPC method; receives parsed params, returns the result (or throws). */
export type RpcHandler = (params: unknown) => unknown | Promise<unknown>;

/** A table of JSON-RPC methods. */
export type RpcMethods = Record<string, RpcHandler>;

/** Standard JSON-RPC error codes. */
export const RPC = { PARSE: -32700, INVALID: -32600, NO_METHOD: -32601, BAD_PARAMS: -32602, INTERNAL: -32603 } as const;

/**
 * Answers one JSON-RPC message with the first matching method of the table.
 *
 * @param msg - The parsed message (may be anything the client sent).
 * @param methods - The method table.
 * @returns The answer, or undefined for a notification (no id).
 */
export async function rpcHandle(msg: unknown, methods: RpcMethods): Promise<RpcAnswer | undefined> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, RPC.INVALID, "One JSON-RPC request per message.");
  const m = msg as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return err(null, RPC.INVALID, "Not a JSON-RPC 2.0 request.");
  const id = (typeof m.id === "string" || typeof m.id === "number" || m.id === null) ? m.id : null;
  const handler = methods[m.method];
  if (!handler) return id === undefined ? undefined : err(id, RPC.NO_METHOD, `Unknown method: ${m.method}`);
  if (id === undefined) return undefined; // notification: run nothing else, answer nothing
  try {
    return ok(id, await handler(m.params));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return err(id, RPC.INTERNAL, message);
  }
}

/**
 * Parses one newline-delimited JSON-RPC message, returning the parsed value or a parse-error answer.
 *
 * @param line - One line of stdin input.
 * @returns `[value, undefined]` when it parsed, `[line, answer]` with an error answer when it did not.
 */
export function rpcParse(line: string): [unknown, undefined] | [string, RpcAnswer] {
  try {
    return [JSON.parse(line), undefined];
  } catch {
    return [line, err(null, RPC.PARSE, "Parse error")];
  }
}

/**
 * Runs a newline-delimited JSON-RPC daemon over stdin/stdout: each line is one request, each answer one line.
 *
 * @param methods - The method table.
 * @param input - Readable stream (default process.stdin).
 * @param output - Writable stream (default process.stdout).
 */
export async function rpcServeStdio(methods: RpcMethods, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<void> {
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [value, parseError] = rpcParse(trimmed);
    const answer = parseError ?? (await rpcHandle(value, methods));
    if (answer) output.write(JSON.stringify(answer) + "\n");
  }
}
