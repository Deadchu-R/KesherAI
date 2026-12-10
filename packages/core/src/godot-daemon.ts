import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

/**
 * Manages a long-lived Godot headless daemon with dummy renderer.
 *
 * Spawns `godot --headless --rendering-driver dummy` and communicates via
 * JSON-RPC 2.0 over stdio. The daemon sleeps after 5 minutes of idle time
 * to conserve RAM (<75 MB when active). Phone stand-in edits route through
 * this daemon when the editor is closed.
 *
 * @example
 * ```ts
 * const daemon = new GodotDaemon("/usr/bin/godot", "/path/to/project");
 * await daemon.start();
 * const result = await daemon.call("scene/validate", { scenePath: "res://main.tscn" });
 * await daemon.stop();
 * ```
 */

/** JSON-RPC 2.0 request frame. */
interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

/** JSON-RPC 2.0 success response. */
interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: string | number;
  result: unknown;
}

/** JSON-RPC 2.0 error object. */
interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/** JSON-RPC 2.0 error response. */
interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: string | number | null;
  error: JsonRpcError;
}

/** JSON-RPC 2.0 notification (no id). */
interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
}

type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;
type JsonRpcMessage = JsonRpcResponse | JsonRpcNotification;

/** Configuration for the Godot daemon. */
export interface GodotDaemonOptions {
  /** Path to the Godot executable. */
  godotPath: string;
  /** Path to the Godot project folder (containing project.godot). */
  projectDir: string;
  /** Idle timeout in milliseconds before the daemon sleeps (default 5 minutes). */
  idleTimeoutMs?: number;
  /** Optional path to the headless bridge script (default: res://addons/kesher_bridge/headless_bridge.gd). */
  bridgeScript?: string;
}

/** Pending RPC call waiting for a response. */
interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Default idle timeout: 5 minutes. */
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

/** Default RPC call timeout: 30 seconds. */
const CALL_TIMEOUT_MS = 30_000;

/**
 * Long-lived Godot headless daemon with dummy renderer.
 *
 * Communicates via JSON-RPC 2.0 over stdio. Automatically stops after
 * the configured idle timeout to conserve system resources.
 */
export class GodotDaemon extends EventEmitter {
  private readonly godotPath: string;
  private readonly projectDir: string;
  private readonly idleTimeoutMs: number;
  private readonly bridgeScript: string;

  private process: ChildProcess | null = null;
  private pendingCalls = new Map<string | number, PendingCall>();
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private buffer = "";
  private _running = false;

  constructor(options: GodotDaemonOptions) {
    super();
    this.godotPath = options.godotPath;
    this.projectDir = options.projectDir;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.bridgeScript = options.bridgeScript ?? "res://addons/kesher_bridge/headless_bridge.gd";
  }

  /** Whether the daemon process is currently running. */
  get running(): boolean {
    return this._running;
  }

  /**
   * Starts the Godot headless daemon process.
   *
   * Spawns `godot --headless --rendering-driver dummy --path <projectDir> -s <bridgeScript>`
   * and sets up stdio communication. Resets the idle timer on activity.
   *
   * @throws If the daemon fails to start or exits immediately.
   */
  async start(): Promise<void> {
    if (this._running) return;

    const args = [
      "--headless",
      "--rendering-driver", "dummy",
      "--path", this.projectDir,
      "-s", this.bridgeScript,
    ];

    return new Promise((resolve, reject) => {
      try {
        this.process = spawn(this.godotPath, args, {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

        this.process.stdout?.on("data", (chunk: Buffer) => this.onStdout(chunk));
        this.process.stderr?.on("data", (chunk: Buffer) => {
          this.emit("log", { level: "stderr", message: chunk.toString().trim() });
        });

        this.process.on("error", (err) => {
          this._running = false;
          reject(err);
        });

        this.process.on("exit", (code) => {
          this._running = false;
          this.rejectAllPending(new Error(`Godot daemon exited with code ${code}`));
          this.emit("exit", code);
        });

        // Give the process a moment to fail fast
        const startCheck = setTimeout(() => {
          if (this.process && !this.process.killed) {
            this._running = true;
            this.resetIdleTimer();
            resolve();
          }
        }, 100);

        this.process.once("exit", () => {
          clearTimeout(startCheck);
          if (!this._running) {
            reject(new Error("Godot daemon exited during startup"));
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Sends a JSON-RPC request to the daemon and waits for the response.
   *
   * Resets the idle timer on each call. Times out after 30 seconds if no
   * response is received.
   *
   * @param method - The RPC method name (e.g., "scene/validate", "ping").
   * @param params - Optional parameters for the method.
   * @returns The result field from the JSON-RPC response.
   * @throws If the daemon is not running, times out, or returns an error.
   */
  async call(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this._running || !this.process?.stdin) {
      throw new Error("Godot daemon is not running");
    }

    const id = this.nextId++;
    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    this.resetIdleTimer();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(id);
        reject(new Error(`RPC call '${method}' timed out after ${CALL_TIMEOUT_MS}ms`));
      }, CALL_TIMEOUT_MS);

      this.pendingCalls.set(id, { resolve, reject, timer });

      const line = JSON.stringify(request) + "\n";
      this.process!.stdin!.write(line, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pendingCalls.delete(id);
          reject(err);
        }
      });
    });
  }

  /**
   * Stops the daemon gracefully by sending a shutdown request.
   *
   * Falls back to killing the process if the shutdown request fails.
   */
  async stop(): Promise<void> {
    if (!this._running) return;

    try {
      await this.call("shutdown");
    } catch {
      // Ignore errors during shutdown
    }

    this.kill();
  }

  /** Kills the daemon process immediately without graceful shutdown. */
  kill(): void {
    this.clearIdleTimer();
    this.rejectAllPending(new Error("Godot daemon was killed"));

    if (this.process) {
      this.process.kill();
      this.process = null;
    }
    this._running = false;
  }

  /** Processes stdout data, parsing newline-delimited JSON-RPC messages. */
  private onStdout(chunk: Buffer): void {
    this.buffer += chunk.toString();
    let newlineIndex: number;

    while ((newlineIndex = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);

      if (line.length === 0) continue;

      try {
        const msg = JSON.parse(line) as JsonRpcMessage;
        this.handleMessage(msg);
      } catch {
        this.emit("log", { level: "parse-error", message: line });
      }
    }
  }

  /** Routes a parsed JSON-RPC message to the appropriate handler. */
  private handleMessage(msg: JsonRpcMessage): void {
    // Notification (no id)
    if (!("id" in msg) || msg.id === undefined || msg.id === null) {
      const notif = msg as JsonRpcNotification;
      this.emit("notification", notif.method, notif.params);
      return;
    }

    // Response with id
          const response = msg as JsonRpcResponse;
          if (response.id === null || response.id === undefined) {
            this.emit("log", { level: "warning", message: "Response with null id" });
            return;
          }
          const pending = this.pendingCalls.get(response.id);
          if (!pending) {
            this.emit("log", { level: "warning", message: `No pending call for id ${response.id}` });
            return;
          }

          clearTimeout(pending.timer);
          this.pendingCalls.delete(response.id);

    if ("error" in response) {
      const err = response.error;
      pending.reject(new Error(`RPC error ${err.code}: ${err.message}`));
    } else {
      pending.resolve((response as JsonRpcSuccess).result);
    }
  }

  /** Resets the idle timer, stopping the daemon if it expires. */
  private resetIdleTimer(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.emit("idle");
      this.stop().catch(() => this.kill());
    }, this.idleTimeoutMs);
  }

  /** Clears the idle timer if set. */
  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** Rejects all pending RPC calls with the given error. */
  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pendingCalls) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pendingCalls.delete(id);
    }
  }
}