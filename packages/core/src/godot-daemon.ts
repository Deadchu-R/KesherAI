/**
 * Godot headless daemon (dummy renderer) — GE-18.
 *
 * Long-lived `godot --headless --rendering-driver dummy` JSON-RPC bridge.
 * Sleeps after 5 minutes of idle; stops during heavy generation so the PC
 * can focus on image/video/3D work. Phone stand-in edits go through it.
 *
 * Texts the user sees: Hebrew + English via `L(he, en)` in callers; this
 * module stays language-neutral and returns structured errors only.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

/** Idle timeout before the daemon sleeps (ms). */
export const GODOT_DAEMON_IDLE_MS = 5 * 60 * 1000;

/** Maximum RAM the daemon should use (bytes). Spec: under 75 MB. */
export const GODOT_DAEMON_RAM_LIMIT = 75 * 1024 * 1024;

/** Options for constructing a {@link GodotDaemon}. */
export interface GodotDaemonOptions {
  /** Path to the godot binary. Defaults to `godot` on PATH. */
  godotBin?: string;
  /** Extra arguments inserted before `--headless`. Used by tests to point at a fake script. */
  extraArgs?: string[];
  /** Project path passed to `--path`. Required for scene/resource ops. */
  projectPath?: string;
  /** Idle timeout override (ms). Defaults to GODOT_DAEMON_IDLE_MS. */
  idleMs?: number;
  /**
   * When true, the daemon will refuse new requests and stop itself if a
   * heavy generation gate is active. Caller sets this via setHeavyGate().
   */
  heavyGate?: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * JSON-RPC 2.0 request shape sent over stdio to the Godot headless bridge.
 * The GDScript counterpart reads one line per request and writes one line
 * per response; this module handles the framing.
 */
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

/** JSON-RPC 2.0 response shape received from the Godot headless bridge. */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * Manages a single long-lived Godot headless process with dummy renderer.
 *
 * - Spawns `godot --headless --rendering-driver dummy [--path <project>]`.
 * - Sends JSON-RPC requests over stdin, receives responses on stdout.
 * - Tracks last activity; stops the child after `idleMs` without calls.
 * - Honours a heavy-generation gate: when set, new calls fail fast and the
 *   daemon stops so GPU/CPU can focus on the generation workload.
 *
 * Emitted events:
 * - `started`: child spawned successfully.
 * - `stopped`: child exited (code, signal).
 * - `error`: non-fatal stderr line or parse failure.
 */
export class GodotDaemon extends EventEmitter {
  private readonly godotBin: string;
  private readonly extraArgs: string[];
  private readonly projectPath?: string;
  private readonly idleMs: number;
  private heavyGate: boolean;

  private child: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number | string, PendingRequest>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private buffer = "";
  private stopping = false;

  /** Creates a daemon; call {@link start} or {@link request} to spawn the child. */
  constructor(options: GodotDaemonOptions = {}) {
    super();
    this.godotBin = options.godotBin ?? "godot";
    this.extraArgs = options.extraArgs ?? [];
    this.projectPath = options.projectPath;
    this.idleMs = options.idleMs ?? GODOT_DAEMON_IDLE_MS;
    this.heavyGate = options.heavyGate ?? false;
  }

  /** Whether the underlying Godot process is currently running. */
  isRunning(): boolean {
    return this.child !== null && !this.stopping;
  }

  /** Whether the heavy-generation gate is currently blocking requests. */
  isHeavyGate(): boolean {
    return this.heavyGate;
  }

  /**
   * Toggle the heavy-generation gate. When enabled, new requests fail fast
   * and the daemon stops itself so the PC can focus on generation work.
   */
  setHeavyGate(on: boolean): void {
    this.heavyGate = on;
    if (on) {
      void this.stop();
    }
  }

  /** Start the Godot headless child. No-op if already running. */
  start(): void {
    if (this.child || this.stopping) return;
    const args = [...this.extraArgs, "--headless", "--rendering-driver", "dummy"];
     if (this.projectPath) {
     args.push("--path", this.projectPath);
     }
    const child = spawn(this.godotBin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    this.child = child;
    this.resetIdleTimer();

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.onStdout(chunk));
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      const line = chunk.toString().trim();
      if (line) this.emit("error", new Error(`godot stderr: ${line}`));
    });
    child.on("exit", (code, signal) => {
      this.child = null;
      this.clearIdleTimer();
      this.failPending(new Error(`godot exited (code=${code}, signal=${signal})`));
      this.emit("stopped", { code, signal });
    });
    child.on("error", (err) => {
      this.child = null;
      this.clearIdleTimer();
      this.failPending(err);
      this.emit("error", err);
    });
    this.emit("started");
  }

  /** Stop the daemon gracefully. Resolves when the child has exited. */
  async stop(): Promise<void> {
    if (!this.child || this.stopping) return;
    this.stopping = true;
    this.clearIdleTimer();
    const child = this.child;
    const done = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    try {
      child.stdin?.end();
    } catch {
      // ignore write-after-end races
    }
    child.kill("SIGTERM");
    await done;
    this.stopping = false;
  }

  /**
   * Send a JSON-RPC request to the Godot bridge and wait for the matching
   * response. Starts the daemon lazily if it is not running. Rejects when
   * the heavy gate is on, the child exits, or the call times out.
   */
  async request(method: string, params?: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (this.heavyGate) {
      throw new Error("Godot daemon paused: heavy generation in progress");
    }
    if (!this.child && !this.stopping) this.start();
    if (!this.child) {
      throw new Error("Godot daemon failed to start");
    }
    this.resetIdleTimer();
    const id = this.nextId++;
    const payload: JsonRpcRequest = { jsonrpc: "2.0", id, method, params };
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`godot request ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child!.stdin!.write(`${JSON.stringify(payload)}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /** Touch the idle timer without sending a request (e.g. keep-alive). */
  touch(): void {
    if (this.child && !this.stopping) this.resetIdleTimer();
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg: JsonRpcResponse;
      try {
        msg = JSON.parse(line) as JsonRpcResponse;
      } catch (err) {
        this.emit("error", new Error(`godot parse error: ${(err as Error).message}`));
        continue;
      }
      if (msg.id === null || msg.id === undefined) {
        this.emit("notification", msg);
        continue;
      }
      const pending = this.pending.get(msg.id);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        pending.reject(new Error(msg.error.message ?? "godot rpc error"));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (this.idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      void this.stop();
    }, this.idleMs);
    // Unref so the timer alone does not keep Node alive.
    if (this.idleTimer && typeof this.idleTimer === "object" && "unref" in this.idleTimer) {
      (this.idleTimer as NodeJS.Timeout).unref();
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private failPending(err: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this.pending.delete(id);
    }
  }
}