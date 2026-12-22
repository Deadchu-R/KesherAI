/**
 * Local IPC for side apps: a Unix domain socket (macOS, Linux) or a Windows named pipe, carrying
 * Codex-style JSON-RPC 2.0 (one JSON message per line) in both directions.
 *
 * Two planes share one connection:
 * - the control plane: requests and responses (`thread/start`, `turn/start`, `turn/interrupt`, and the
 *   server's own requests to the client, such as `item/requestApproval`);
 * - the event plane: notifications streamed as a turn runs (`thread/started`, `turn/started`,
 *   `item/started`, `item/completed`, `turn/paused`, `turn/resumed`, `turn/completed`).
 *
 * When a turn needs approval, the server sends `turn/paused`, asks the client with a request and waits;
 * the turn goes on (`turn/resumed`) only when the client answers. An interrupt or a closed connection
 * answers every open approval with "decline", so a paused turn always ends cleanly.
 */

import { createServer, connect, type Server, type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlink } from "node:fs/promises";

/** A JSON-RPC 2.0 request id. */
export type RpcId = string | number;

/** One JSON-RPC 2.0 error. */
export interface RpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

/** Standard JSON-RPC 2.0 error codes used here. */
export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

/** An error a request handler throws to answer with a JSON-RPC error. */
export class RpcError extends Error {
  /**
   * @param code - The JSON-RPC error code.
   * @param message - What went wrong.
   * @param data - Optional extra details.
   */
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

/** Handles one incoming request; its return value is the result. */
export type RpcRequestHandler = (params: unknown) => unknown;
/** Handles one incoming notification. */
export type RpcNotificationHandler = (params: unknown) => void;

/** The largest line (one message) a peer accepts, in characters. */
const MAX_LINE = 8 * 1024 * 1024;

/**
 * The endpoint for a named IPC server on this platform: `\\.\pipe\kesher-<name>` on Windows,
 * a `kesher-<name>.sock` file in the temp folder elsewhere.
 * @param name - A short name made of letters, digits, `-` and `_`.
 * @param platform - The platform (defaults to this one; set it in tests).
 */
export function ipcEndpoint(name: string, platform: NodeJS.Platform = process.platform): string {
  if (!/^[\w-]{1,64}$/.test(name)) throw new Error(`Bad IPC name: ${name}`);
  return platform === "win32" ? `\\\\.\\pipe\\kesher-${name}` : join(tmpdir(), `kesher-${name}.sock`);
}

/**
 * One end of a JSON-RPC 2.0 connection over a stream socket, framed as one JSON message per line.
 * Both ends can send requests and notifications, so the same class serves the server and the client.
 */
export class RpcPeer {
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<RpcId, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly requestHandlers = new Map<string, RpcRequestHandler>();
  private readonly notificationHandlers = new Map<string, RpcNotificationHandler[]>();
  private readonly closeHandlers: (() => void)[] = [];
  private closedFlag = false;

  /** @param socket - A connected socket (UDS, named pipe or TCP). */
  constructor(readonly socket: Socket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("error", () => this.markClosed());
    socket.on("close", () => this.markClosed());
  }

  /** Whether the connection has closed. */
  get closed(): boolean {
    return this.closedFlag;
  }

  /**
   * Answers incoming requests for one method.
   * @param method - The method name.
   * @param handler - Returns the result (or a promise of it); throw an {@link RpcError} to answer with an error.
   */
  onRequest(method: string, handler: RpcRequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  /**
   * Listens to incoming notifications for one method (`*` for all; it gets `{ method, params }`).
   * @param method - The method name, or `*`.
   * @param handler - Called with the notification's params.
   */
  onNotification(method: string, handler: RpcNotificationHandler): void {
    const list = this.notificationHandlers.get(method) ?? [];
    list.push(handler);
    this.notificationHandlers.set(method, list);
  }

  /**
   * Runs once when the connection closes.
   * @param handler - Called after the pending requests were rejected.
   */
  onClose(handler: () => void): void {
    if (this.closedFlag) handler();
    else this.closeHandlers.push(handler);
  }

  private markClosed(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    for (const { reject } of this.pending.values()) reject(new Error("The connection closed."));
    this.pending.clear();
    for (const run of this.closeHandlers.splice(0)) run();
  }

  /**
   * Sends a request and waits for its answer.
   * @param method - The method name.
   * @param params - The params object.
   * @returns The result; rejects with an {@link RpcError} on an error answer or if the connection closes.
   */
  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (this.closedFlag) return Promise.reject(new Error("The connection closed."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  /**
   * Sends a notification (no answer).
   * @param method - The method name.
   * @param params - The params object.
   */
  notify(method: string, params?: unknown): void {
    if (this.closedFlag) return;
    this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  /** Closes the connection. */
  close(): void {
    this.socket.end();
    this.markClosed();
  }

  private write(message: object): void {
    if (!this.socket.writable) return;
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE && !this.buffer.includes("\n")) {
      this.write({ jsonrpc: "2.0", id: null, error: { code: RpcErrorCode.InvalidRequest, message: "Message too large." } });
      this.socket.destroy();
      return;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.write({ jsonrpc: "2.0", id: null, error: { code: RpcErrorCode.ParseError, message: "Parse error." } });
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      this.write({ jsonrpc: "2.0", id: null, error: { code: RpcErrorCode.InvalidRequest, message: "Invalid request." } });
      return;
    }
    const m = message as { id?: RpcId | null; method?: unknown; params?: unknown; result?: unknown; error?: RpcErrorBody };
    if (typeof m.method === "string") {
      if (m.id === undefined || m.id === null) this.dispatchNotification(m.method, m.params);
      else void this.dispatchRequest(m.id, m.method, m.params);
      return;
    }
    if (m.id === undefined || m.id === null) return;
    const waiting = this.pending.get(m.id);
    if (!waiting) return;
    this.pending.delete(m.id);
    if (m.error) waiting.reject(new RpcError(m.error.code, m.error.message, m.error.data));
    else waiting.resolve(m.result);
  }

  private dispatchNotification(method: string, params: unknown): void {
    for (const handler of this.notificationHandlers.get(method) ?? []) handler(params);
    for (const handler of this.notificationHandlers.get("*") ?? []) handler({ method, params });
  }

  private async dispatchRequest(id: RpcId, method: string, params: unknown): Promise<void> {
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      this.write({ jsonrpc: "2.0", id, error: { code: RpcErrorCode.MethodNotFound, message: `Method not found: ${method}` } });
      return;
    }
    try {
      const result = await handler(params);
      this.write({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (error) {
      const body: RpcErrorBody = error instanceof RpcError
        ? { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) }
        : { code: RpcErrorCode.InternalError, message: error instanceof Error ? error.message : String(error) };
      this.write({ jsonrpc: "2.0", id, error: body });
    }
  }
}

/** A thread: one conversation with its turns. */
export interface IpcThread {
  id: string;
  turns: IpcTurn[];
}

/** Where a turn is. */
export type IpcTurnStatus = "inProgress" | "paused" | "completed" | "interrupted" | "failed";

/** A turn: one user input and the items the agent made for it. */
export interface IpcTurn {
  id: string;
  threadId: string;
  status: IpcTurnStatus;
  items: IpcItem[];
  error?: string;
}

/** One item in a turn (a message, a command, a file change, ...). */
export interface IpcItem {
  id: string;
  type: string;
  [key: string]: unknown;
}

/** The client's answer to an approval request. */
export type ApprovalDecision = "accept" | "decline";

/** What a turn asks the client to approve. */
export interface ApprovalRequest {
  /** The item the approval is for (a command, a file change, ...). */
  itemId?: string;
  /** A short reason shown to the user. */
  reason?: string;
  /** What exactly would run or change. */
  [key: string]: unknown;
}

/** What a turn runner gets to report its work. */
export interface TurnContext {
  thread: IpcThread;
  turn: IpcTurn;
  /** The user's input for this turn. */
  input: unknown;
  /** Aborts when the turn is interrupted or the client leaves. */
  signal: AbortSignal;
  /** Streams `item/started` and keeps the item; returns it with an id. */
  startItem(item: Omit<IpcItem, "id"> & { id?: string }): IpcItem;
  /** Streams `item/completed` with the final item. */
  completeItem(item: IpcItem): void;
  /** Streams an `item/delta` (part of an item still being made, such as message text). */
  itemDelta(itemId: string, delta: unknown): void;
  /**
   * Pauses the turn and asks the client (`item/requestApproval`); resolves with its decision.
   * Resolves "decline" if the turn is interrupted or the client leaves.
   */
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}

/** Runs one turn. Resolve to finish it as completed; throw to fail it. */
export type TurnRunner = (context: TurnContext) => Promise<void>;

/** Options for {@link AppIpcServer}. */
export interface AppIpcServerOptions {
  /** Runs each turn. */
  runTurn: TurnRunner;
  /** The server's name, given back by `initialize`. */
  name?: string;
}

interface ConnectionState {
  peer: RpcPeer;
  threads: Map<string, IpcThread>;
  running: Map<string, { controller: AbortController; done: Promise<void>; approvals: Set<(decision: ApprovalDecision) => void> }>;
}

/**
 * The side-app server: listens on a UDS or a named pipe and serves threads, turns and items over JSON-RPC 2.0.
 * Requests: `initialize`, `thread/start`, `thread/read`, `turn/start`, `turn/interrupt`.
 * Server requests: `item/requestApproval` (answered with `{ decision: "accept" | "decline" }`).
 */
export class AppIpcServer {
  private server: Server | null = null;
  private endpoint = "";
  private readonly connections = new Set<ConnectionState>();

  /** @param options - The turn runner and the server's name. */
  constructor(private readonly options: AppIpcServerOptions) {}

  /** Where the server listens (empty until {@link listen}). */
  get address(): string {
    return this.endpoint;
  }

  /**
   * Starts listening. On a UDS an old socket file left by a crash is removed first.
   * @param endpoint - A socket path or a `\\.\pipe\...` name (see {@link ipcEndpoint}).
   */
  async listen(endpoint: string): Promise<void> {
    if (!endpoint.startsWith("\\\\.\\pipe\\")) await unlink(endpoint).catch(() => undefined);
    const server = createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
    this.endpoint = endpoint;
  }

  /** Stops listening, interrupts running turns and closes every connection. */
  async close(): Promise<void> {
    for (const connection of this.connections) connection.peer.close();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.endpoint && !this.endpoint.startsWith("\\\\.\\pipe\\")) await unlink(this.endpoint).catch(() => undefined);
  }

  private accept(socket: Socket): void {
    const state: ConnectionState = { peer: new RpcPeer(socket), threads: new Map(), running: new Map() };
    this.connections.add(state);
    const { peer } = state;
    peer.onClose(() => {
      this.connections.delete(state);
      for (const run of state.running.values()) {
        run.controller.abort();
        for (const answer of run.approvals) answer("decline");
      }
    });
    peer.onRequest("initialize", () => ({ serverInfo: { name: this.options.name ?? "kesher", protocol: "jsonrpc-2.0" } }));
    peer.onRequest("thread/start", () => {
      const thread: IpcThread = { id: randomUUID(), turns: [] };
      state.threads.set(thread.id, thread);
      peer.notify("thread/started", { thread: summary(thread) });
      return { thread: summary(thread) };
    });
    peer.onRequest("thread/read", (params) => ({ thread: this.thread(state, params) }));
    peer.onRequest("turn/start", (params) => this.startTurn(state, params));
    peer.onRequest("turn/interrupt", async (params) => {
      const thread = this.thread(state, params);
      const turnId = (params as { turnId?: unknown }).turnId;
      const run = typeof turnId === "string" ? state.running.get(turnId) : undefined;
      if (!run || !thread.turns.some((turn) => turn.id === turnId)) throw new RpcError(RpcErrorCode.InvalidParams, "No such running turn.");
      run.controller.abort();
      for (const answer of run.approvals) answer("decline");
      await run.done;
      return {};
    });
  }

  private thread(state: ConnectionState, params: unknown): IpcThread {
    const threadId = (params as { threadId?: unknown } | undefined)?.threadId;
    const thread = typeof threadId === "string" ? state.threads.get(threadId) : undefined;
    if (!thread) throw new RpcError(RpcErrorCode.InvalidParams, "No such thread.");
    return thread;
  }

  private startTurn(state: ConnectionState, params: unknown): { turn: IpcTurn } {
    const thread = this.thread(state, params);
    if (thread.turns.some((turn) => turn.status === "inProgress" || turn.status === "paused")) {
      throw new RpcError(RpcErrorCode.InvalidRequest, "A turn is already running in this thread.");
    }
    const { peer } = state;
    const turn: IpcTurn = { id: randomUUID(), threadId: thread.id, status: "inProgress", items: [] };
    thread.turns.push(turn);
    const controller = new AbortController();
    const approvals = new Set<(decision: ApprovalDecision) => void>();
    const ids = { threadId: thread.id, turnId: turn.id };
    let pausedCount = 0;

    const context: TurnContext = {
      thread,
      turn,
      input: (params as { input?: unknown }).input,
      signal: controller.signal,
      startItem: (item) => {
        const full = { ...item, id: item.id ?? randomUUID() } as IpcItem;
        turn.items.push(full);
        peer.notify("item/started", { ...ids, item: full });
        return full;
      },
      completeItem: (item) => {
        const index = turn.items.findIndex((known) => known.id === item.id);
        if (index >= 0) turn.items[index] = item;
        else turn.items.push(item);
        peer.notify("item/completed", { ...ids, item });
      },
      itemDelta: (itemId, delta) => peer.notify("item/delta", { ...ids, itemId, delta }),
      requestApproval: (request) => {
        if (controller.signal.aborted || peer.closed) return Promise.resolve("decline");
        return new Promise<ApprovalDecision>((resolve) => {
          let settled = false;
          const answer = (decision: ApprovalDecision): void => {
            if (settled) return;
            settled = true;
            approvals.delete(answer);
            pausedCount--;
            if (pausedCount === 0 && turn.status === "paused") {
              turn.status = "inProgress";
              if (!controller.signal.aborted) peer.notify("turn/resumed", { ...ids, decision });
            }
            resolve(decision);
          };
          approvals.add(answer);
          pausedCount++;
          turn.status = "paused";
          peer.notify("turn/paused", { ...ids, reason: "approval", request });
          peer.request<{ decision?: unknown }>("item/requestApproval", { ...ids, ...request })
            .then((result) => answer(result?.decision === "accept" ? "accept" : "decline"))
            .catch(() => answer("decline"));
        });
      },
    };

    peer.notify("turn/started", { ...ids, turn: { ...turn, items: [] } });
    const done = (async () => {
      await Promise.resolve(); // let turn/start register the run first
      try {
        await this.options.runTurn(context);
        turn.status = controller.signal.aborted ? "interrupted" : "completed";
      } catch (error) {
        turn.status = controller.signal.aborted ? "interrupted" : "failed";
        if (turn.status === "failed") turn.error = error instanceof Error ? error.message : String(error);
      } finally {
        for (const answer of approvals) answer("decline");
        state.running.delete(turn.id);
        peer.notify("turn/completed", { ...ids, turn });
      }
    })();
    state.running.set(turn.id, { controller, done, approvals });
    return { turn: { ...turn, items: [] } };
  }
}

function summary(thread: IpcThread): { id: string; turns: { id: string; status: IpcTurnStatus }[] } {
  return { id: thread.id, turns: thread.turns.map((turn) => ({ id: turn.id, status: turn.status })) };
}

/**
 * Connects to an IPC server (a UDS path or a named pipe).
 * @param endpoint - Where the server listens (see {@link ipcEndpoint}).
 * @returns A peer for requests, notifications and answering the server's approval requests.
 */
export function connectIpc(endpoint: string): Promise<RpcPeer> {
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint);
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(new RpcPeer(socket));
    });
  });
}
