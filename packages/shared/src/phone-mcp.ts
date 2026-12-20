/**
 * The phone's MCP server (Streamable HTTP, JSON replies): KesherAI on the computer reaches the phone over the LAN,
 * Tailscale or USB (adb forward) and calls `phone_task_status`, `phone_task_submit`, `phone_task_answer` and
 * `phone_task_stop`. This file is the protocol only (token check, JSON-RPC, the four tools); the Android app's
 * HTTP listener passes each POST body and its Authorization header to {@link handlePhoneMcp}.
 */
import { timingSafeEqual } from "node:crypto";

/** What the phone's agent offers to the MCP server. */
export interface PhoneTaskHost {
  status(): { state: "idle" | "running" | "waiting" | "done" | "failed" | "stopped"; taskId?: string; text?: string; question?: string };
  submit(task: string): { taskId: string };
  answer(taskId: string, answer: string): boolean;
  stop(taskId?: string): boolean;
}

/** What one POST gets back. */
export interface PhoneMcpReply {
  /** HTTP status. */
  status: number;
  /** JSON body; absent for notifications (202). */
  body?: unknown;
}

const TOOLS = [
  { name: "phone_task_status", description: "State of the phone's current task (idle, running, waiting, done, failed, stopped).", inputSchema: { type: "object", properties: {} } },
  { name: "phone_task_submit", description: "Start a task on the phone.", inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } },
  { name: "phone_task_answer", description: "Answer a question the phone's task is waiting on.", inputSchema: { type: "object", properties: { taskId: { type: "string" }, answer: { type: "string" } }, required: ["taskId", "answer"] } },
  { name: "phone_task_stop", description: "Stop the phone's running task.", inputSchema: { type: "object", properties: { taskId: { type: "string" } } } },
];

/** True when the Authorization header is `Bearer <token>` (constant-time; an empty token never matches). */
export function phoneMcpAuthorized(header: string | undefined, token: string): boolean {
  if (!token || !header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (id: unknown, t: string, isError = false) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: t }], isError } });

function callTool(host: PhoneTaskHost, id: unknown, name: string, args: Record<string, unknown>) {
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim() : "");
  switch (name) {
    case "phone_task_status":
      return text(id, JSON.stringify(host.status()));
    case "phone_task_submit": {
      const task = str("task");
      if (!task) return text(id, "task is required", true);
      return text(id, JSON.stringify(host.submit(task)));
    }
    case "phone_task_answer": {
      if (!str("taskId") || !str("answer")) return text(id, "taskId and answer are required", true);
      return host.answer(str("taskId"), str("answer")) ? text(id, "ok") : text(id, "no such task is waiting", true);
    }
    case "phone_task_stop":
      return host.stop(str("taskId") || undefined) ? text(id, "stopped") : text(id, "nothing to stop", true);
    default:
      return rpcError(id, -32602, `unknown tool: ${name}`);
  }
}

/** One POST to the phone's /mcp endpoint. */
export function handlePhoneMcp(host: PhoneTaskHost, token: string, authorization: string | undefined, body: unknown): PhoneMcpReply {
  if (!phoneMcpAuthorized(authorization, token)) return { status: 401, body: { error: "unauthorized" } };
  const msg = body as { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } } | null;
  if (!msg || typeof msg !== "object" || typeof msg.method !== "string") return { status: 400, body: rpcError(null, -32600, "invalid request") };
  if (msg.id === undefined) return { status: 202 };
  switch (msg.method) {
    case "initialize":
      return { status: 200, body: { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "kesherai-phone", version: "1" } } } };
    case "ping":
      return { status: 200, body: { jsonrpc: "2.0", id: msg.id, result: {} } };
    case "tools/list":
      return { status: 200, body: { jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } } };
    case "tools/call": {
      const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? (msg.params.arguments as Record<string, unknown>) : {};
      return { status: 200, body: callTool(host, msg.id, String(msg.params?.name ?? ""), args) };
    }
    default:
      return { status: 200, body: rpcError(msg.id, -32601, "method not found") };
  }
}
