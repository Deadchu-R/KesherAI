/**
 * Versioned kesherd RPC schema: the HTTP routes, the SSE stream and the WebSocket
 * frames a client (the web app, the phone, a future Rust UI) may rely on.
 * This file is the source of truth; `docs/rpc/kesherd-v1.openapi.json` is generated from it
 * (see kesherd-rpc.test.ts) and clients take their types from here.
 */

/** Version of the wire contract. Bump the major number for a breaking change. */
export const KESHERD_RPC_VERSION = "1.0.0";

/** One HTTP route of kesherd. */
export interface KesherdRoute {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  /** Request body type name in `KESHERD_RPC_TYPES`, if any. */
  request?: string;
  /** Response body type name; `"sse"` for an event stream. */
  response: string;
}

/** Body of `POST /api/conversations`. */
export interface CreateConversationRequest {
  kind: "chat" | "code";
  projectId?: string;
  modelId?: string;
  mode?: string;
  workspace?: string;
}

/** Body of `POST /api/conversations/:id/messages`. */
export interface SendMessageRequest {
  text: string;
}

/** Body of `POST /api/conversations/:id/approvals/:requestId`. */
export interface ApprovalDecisionRequest {
  decision: "allow" | "always" | "deny";
  feedback?: string;
}

/** Body of `POST /api/conversations/:id/answers/:questionId`. */
export interface AnswerRequest {
  text: string;
}

/** A conversation as listed by `GET /api/conversations` (schema name `ConversationSummary`). */
export interface RpcConversationSummary {
  id: string;
  title: string;
  kind: "chat" | "code";
  projectId?: string;
  updatedAt: number;
}

/** One event on the SSE stream; `seq` is 0 for streaming text deltas. */
export interface ConversationEventFrame {
  seq: number;
  type: string;
  [key: string]: unknown;
}

/** A frame on the kesherd WebSocket: a versioned envelope. */
export interface KesherdWsFrame {
  /** Wire version: the major number of `KESHERD_RPC_VERSION`. */
  v: number;
  /** Frame kind, for example `"event"`, `"ping"`, `"error"`. */
  type: string;
  /** Conversation the frame belongs to, if any. */
  conversationId?: string;
  payload?: unknown;
}

/** JSON schemas of every request/response type, keyed by type name. */
export const KESHERD_RPC_TYPES: Record<string, Record<string, unknown>> = {
  CreateConversationRequest: {
    type: "object",
    required: ["kind"],
    properties: {
      kind: { enum: ["chat", "code"] },
      projectId: { type: "string" },
      modelId: { type: "string" },
      mode: { type: "string" },
      workspace: { type: "string" },
    },
  },
  SendMessageRequest: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
  ApprovalDecisionRequest: {
    type: "object",
    required: ["decision"],
    properties: { decision: { enum: ["allow", "always", "deny"] }, feedback: { type: "string" } },
  },
  AnswerRequest: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
  ConversationSummary: {
    type: "object",
    required: ["id", "title", "kind", "updatedAt"],
    properties: {
      id: { type: "string" },
      title: { type: "string" },
      kind: { enum: ["chat", "code"] },
      projectId: { type: "string" },
      updatedAt: { type: "number" },
    },
  },
  ConversationEventFrame: {
    type: "object",
    required: ["seq", "type"],
    properties: { seq: { type: "integer" }, type: { type: "string" } },
    additionalProperties: true,
  },
  KesherdWsFrame: {
    type: "object",
    required: ["v", "type"],
    properties: {
      v: { type: "integer" },
      type: { type: "string" },
      conversationId: { type: "string" },
      payload: {},
    },
  },
  Empty: { type: "object", properties: { ok: { type: "boolean" } } },
};

/** The routes covered by this version of the contract. */
export const KESHERD_ROUTES: KesherdRoute[] = [
  { method: "GET", path: "/api/conversations", summary: "List conversations, newest first", response: "ConversationSummary[]" },
  { method: "POST", path: "/api/conversations", summary: "Create a conversation", request: "CreateConversationRequest", response: "ConversationSummary" },
  { method: "GET", path: "/api/conversations/{id}/events", summary: "SSE: saved events after ?after=<seq>, then live ones", response: "sse" },
  { method: "POST", path: "/api/conversations/{id}/messages", summary: "Send a message; 409 while the agent is busy", request: "SendMessageRequest", response: "Empty" },
  { method: "POST", path: "/api/conversations/{id}/approvals/{requestId}", summary: "Answer a tool approval", request: "ApprovalDecisionRequest", response: "Empty" },
  { method: "POST", path: "/api/conversations/{id}/answers/{questionId}", summary: "Answer an ask_user question", request: "AnswerRequest", response: "Empty" },
  { method: "POST", path: "/api/conversations/{id}/stop", summary: "Stop the agent", response: "Empty" },
];

function ref(name: string): Record<string, unknown> {
  if (name.endsWith("[]")) return { type: "array", items: ref(name.slice(0, -2)) };
  return { $ref: `#/components/schemas/${name}` };
}

/**
 * Builds the OpenAPI 3.1 document for the kesherd contract.
 * The WebSocket frame and the SSE event are listed as component schemas.
 */
export function buildKesherdOpenApi(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of KESHERD_ROUTES) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    const content =
      r.response === "sse"
        ? { "text/event-stream": { schema: ref("ConversationEventFrame") } }
        : { "application/json": { schema: ref(r.response) } };
    (paths[r.path] ??= {})[r.method.toLowerCase()] = {
      summary: r.summary,
      ...(params.length ? { parameters: params } : {}),
      ...(r.request ? { requestBody: { required: true, content: { "application/json": { schema: ref(r.request) } } } } : {}),
      responses: { "200": { description: "OK", content } },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "kesherd", version: KESHERD_RPC_VERSION },
    paths,
    components: { schemas: KESHERD_RPC_TYPES },
  };
}
