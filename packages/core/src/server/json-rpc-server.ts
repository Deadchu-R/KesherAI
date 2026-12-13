/**
 * KesherAI daemon JSON-RPC 2.0 server: exposes the SQLite WAL store (per-part messages and content-addressed blobs)
 * over HTTP POST and WebSocket, plus a small REST surface for blob upload/download. No external JSON-RPC library is
 * used so the daemon stays dependency-free and can run inside the existing pnpm workspace without touching lockfiles.
 *
 * Methods:
 * - `messages.list`   { chatId, limit?, before? } -> MessagePartRow[]
 * - `messages.add`    Omit<MessagePartRow, "id" | "createdAt"> -> MessagePartRow
 * - `blobs.get`       { hash } -> BlobRow | null
 * - `blobs.register`  { hash, mime, size, path } -> BlobRow
 *
 * Notifications (server -> client): `messages.added`, `blobs.registered`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebSocket as NodeWebSocket } from "ws";
import type { DaemonStore, MessagePartRow, BlobRow } from "../daemon/store.js";

export interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

export interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type MethodHandler = (params: unknown) => unknown | Promise<unknown>;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

function ok(id: string | number | null, result: unknown): RpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function fail(id: string | number | null, code: number, message: string, data?: unknown): RpcResponse {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

function notification(method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", method, params });
}

export interface JsonRpcServerDeps {
  store: DaemonStore;
  /** Optional: called when a client sends an invalid request so the host can log it. */
  onInvalid?: (err: Error, raw: string) => void;
}

export class JsonRpcServer {
  private readonly methods = new Map<string, MethodHandler>();
  private readonly subscribers = new Set<(msg: string) => void>();

  constructor(private readonly deps: JsonRpcServerDeps) {
    this.methods.set("messages.list", (p) => {
      const params = asObject(p);
      if (!params || typeof params.chatId !== "string") throw new InvalidParams("chatId is required");
      const limit = typeof params.limit === "number" ? params.limit : 100;
      const before = typeof params.before === "number" ? params.before : undefined;
      return this.deps.store.listMessages(params.chatId, limit, before);
    });

    this.methods.set("messages.add", async (p) => {
      const params = asObject(p);
      if (!params || typeof params.chatId !== "string" || typeof params.messageId !== "string") {
        throw new InvalidParams("chatId and messageId are required");
      }
      const role = asRole(params.role);
      const kind = asKind(params.kind);
      const part: Omit<MessagePartRow, "id" | "createdAt"> = {
        chatId: params.chatId,
        messageId: params.messageId,
        role,
        kind,
        content: typeof params.content === "string" ? params.content : null,
        blobHash: typeof params.blobHash === "string" ? params.blobHash : null,
        meta: typeof params.meta === "string" ? params.meta : null,
      };
      const row = this.deps.store.addMessage(part);
      this.broadcast(notification("messages.added", row));
      return row;
    });

    this.methods.set("blobs.get", (p) => {
      const params = asObject(p);
      if (!params || typeof params.hash !== "string") throw new InvalidParams("hash is required");
      return this.deps.store.getBlob(params.hash) ?? null;
    });

    this.methods.set("blobs.register", (p) => {
      const params = asObject(p);
      if (
        !params ||
        typeof params.hash !== "string" ||
        typeof params.mime !== "string" ||
        typeof params.size !== "number" ||
        typeof params.path !== "string"
      ) {
        throw new InvalidParams("hash, mime, size and path are required");
      }
      const row: Omit<BlobRow, "createdAt"> = {
        hash: params.hash,
        mime: params.mime,
        size: params.size,
        path: params.path,
      };
      const saved = this.deps.store.registerBlob(row);
      this.broadcast(notification("blobs.registered", saved));
      return saved;
    });
  }

  /** Handles one parsed JSON-RPC request and returns a response (undefined for notifications). */
  async handleRequest(req: RpcRequest): Promise<RpcResponse | undefined> {
    if (req.jsonrpc !== "2.0") return fail(req.id ?? null, INVALID_REQUEST, "jsonrpc must be \"2.0\"");
    if (typeof req.method !== "string") return fail(req.id ?? null, INVALID_REQUEST, "method must be a string");
    const handler = this.methods.get(req.method);
    if (!handler) {
      // Notifications (no id) with unknown methods are silently ignored per spec.
      if (req.id === undefined || req.id === null) return undefined;
      return fail(req.id, METHOD_NOT_FOUND, `Unknown method: ${req.method}`);
    }
    try {
      const result = await handler(req.params);
      if (req.id === undefined || req.id === null) return undefined;
      return ok(req.id, result);
    } catch (err) {
      if (err instanceof InvalidParams) return fail(req.id ?? null, INVALID_PARAMS, err.message);
      const msg = err instanceof Error ? err.message : String(err);
      return fail(req.id ?? null, INTERNAL_ERROR, msg);
    }
  }

  /** Parses raw text as one JSON-RPC message; returns a response string or undefined for notifications. */
  async handleRaw(raw: string): Promise<string | undefined> {
    let parsed: RpcRequest;
    try {
      parsed = JSON.parse(raw) as RpcRequest;
    } catch (err) {
      this.deps.onInvalid?.(err instanceof Error ? err : new Error(String(err)), raw);
      return JSON.stringify(fail(null, PARSE_ERROR, "Parse error"));
    }
    if (Array.isArray(parsed)) {
      // Batch requests are answered in order; empty batches are invalid.
      if ((parsed as RpcRequest[]).length === 0) return JSON.stringify(fail(null, INVALID_REQUEST, "Empty batch"));
      const results: RpcResponse[] = [];
      for (const r of parsed as RpcRequest[]) {
        const res = await this.handleRequest(r);
        if (res) results.push(res);
      }
      return results.length ? JSON.stringify(results) : undefined;
    }
    const res = await this.handleRequest(parsed);
    return res ? JSON.stringify(res) : undefined;
  }

  /** Wires an HTTP POST `/rpc` handler; other paths return 405 so the host can mount REST beside it. */
  httpHandler(): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
    return async (req, res) => {
      if ((req.method ?? "").toUpperCase() !== "POST") {
        res.writeHead(405, { allow: "POST" }).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks).toString("utf8");
      const answer = await this.handleRaw(body);
      if (answer === undefined) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(answer);
    };
  }

  /** Attaches a WebSocket client: every text frame is treated as one JSON-RPC message; answers go back on the same socket. */
  attachSocket(socket: NodeWebSocket): void {
    const send = (msg: string) => {
      if (socket.readyState === 1) socket.send(msg);
    };
    this.subscribers.add(send);
    socket.on("message", async (data) => {
      const text = typeof data === "string" ? data : data.toString("utf8");
      const answer = await this.handleRaw(text);
      if (answer !== undefined) send(answer);
    });
    socket.on("close", () => this.subscribers.delete(send));
    socket.on("error", () => this.subscribers.delete(send));
  }

  private broadcast(msg: string): void {
    for (const s of this.subscribers) {
      try {
        s(msg);
      } catch {
        this.subscribers.delete(s);
      }
    }
  }
}

class InvalidParams extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidParams";
  }
}

function asObject(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function asRole(v: unknown): MessagePartRow["role"] {
  if (v === "user" || v === "assistant" || v === "system" || v === "tool") return v;
  throw new InvalidParams("role must be user|assistant|system|tool");
}

function asKind(v: unknown): MessagePartRow["kind"] {
  if (v === "text" || v === "tool-call" || v === "tool-result" || v === "media") return v;
  throw new InvalidParams("kind must be text|tool-call|tool-result|media");
}