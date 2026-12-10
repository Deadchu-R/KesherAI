/**
 * iOS <-> watchOS WCSession native bridge wrapper.
 *
 * Routes four kinds of traffic between the iOS app and its watchOS counterpart through Apple's
 * WCSession API, exposed here as a transport-agnostic interface so the rest of KesherAI can
 * talk to an Apple Watch without knowing whether the underlying link is Bluetooth, Wi-Fi or
 * the relay daemon:
 *
 *   - Live RPCs (`sendMessage`) — request/reply pairs that need an answer within a second or two
 *     (approve/deny an ask, pause a task, read a counter). The caller awaits the reply; if the
 *     watch is unreachable the promise rejects with `WCSessionError`.
 *   - Snapshots (`updateApplicationContext`) — the latest state of something the watch always
 *     wants to show (the status line, the current approval card). Only the most recent value is
 *     kept; older ones are dropped silently.
 *   - Queued data (`transferUserInfo`) — small dictionaries that must arrive eventually but not
 *     right now (a finished chat summary, a new scheduled task). WCSession queues them and
 *     delivers in order when the watch wakes.
 *   - Files (`transferFile`) — audio clips, generated images or other binary payloads. Each
 *     transfer carries metadata and a progress callback; the file lands in the watch's inbox.
 *
 * This module is pure TypeScript on purpose: the actual WCSession calls live in the iOS host
 * (apps/ios/KesherAI/WCSessionBridge.swift) and reach here through the Electron/native bridge.
 * What this file does is define the contract, validate inputs, normalise errors and keep a
 * single place for every Apple-Watch-related log line. Nothing here imports Node APIs that
 * would break in tests; the `WCSessionHost` interface is injected at construction time.
 */

/** A payload that can cross the WCSession boundary (JSON-serialisable). */
export type WCSessionPayload = Record<string, unknown>;

/** Metadata attached to a file transfer. */
export interface WCSessionFileMeta {
  /** Identifier the receiver uses to know what the file is ("audio-reply", "generated-image"). */
  kind: string;
  /** Optional human-readable name shown on the watch. */
  name?: string;
  /** Size in bytes, when known ahead of time. */
  size?: number;
}

/** Progress of a file transfer, 0..1. */
export interface WCSessionFileProgress {
  /** Fraction complete, 0 to 1. */
  fraction: number;
  /** Bytes transferred so far, when the host reports them. */
  transferred?: number;
  /** Total bytes, when known. */
  total?: number;
}

/** Errors raised by the bridge itself (not by WCSession). */
export class WCSessionError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "not-activated"
      | "unreachable"
      | "timeout"
      | "invalid-payload"
      | "file-missing"
      | "cancelled",
  ) {
    super(message);
    this.name = "WCSessionError";
  }
}

/** What the native side must provide. Every method returns a promise so the Swift/ObjC host can be async. */
export interface WCSessionHost {
  /** Whether WCSession is activated and paired with a watch right now. */
  isReachable(): Promise<boolean>;

  /** Send a message and wait for the watch's reply. Rejects with WCSessionError on failure. */
  sendMessage(message: WCSessionPayload): Promise<WCSessionPayload>;

  /** Replace the shared application context. Resolves false when the update was dropped. */
  updateApplicationContext(context: WCSessionPayload): Promise<boolean>;

  /** Queue a userInfo dictionary for delivery. Returns the transfer identifier. */
  transferUserInfo(userInfo: WCSessionPayload): Promise<string>;

  /**
   * Transfer a file. `path` is absolute on the iOS device; `meta` travels with it.
   * `onProgress` is called zero or more times before the promise settles.
   */
  transferFile(
    path: string,
    meta: WCSessionFileMeta,
    onProgress?: (p: WCSessionFileProgress) => void,
  ): Promise<string>;
}

/** Options accepted by {@link WCSessionBridge}. */
export interface WCSessionBridgeOptions {
  /** Milliseconds to wait for a `sendMessage` reply before rejecting with `timeout`. Default 5000. */
  rpcTimeoutMs?: number;
  /** Logger; defaults to no-op. Keep it cheap — this runs on every message. */
  log?: (level: "debug" | "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>) => void;
}

const DEFAULT_RPC_TIMEOUT_MS = 5_000;

/**
 * High-level wrapper around a {@link WCSessionHost}. Validates inputs, enforces timeouts,
 * normalises errors and keeps structured logs. The rest of KesherAI should use this class
 * instead of calling the host directly.
 */
export class WCSessionBridge {
  private readonly rpcTimeoutMs: number;
  private readonly log: NonNullable<WCSessionBridgeOptions["log"]>;

  constructor(
    private readonly host: WCSessionHost,
    options: WCSessionBridgeOptions = {},
  ) {
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.log = options.log ?? (() => undefined);
  }

  /** Whether the watch is reachable right now. Never throws. */
  async isReachable(): Promise<boolean> {
    try {
      return await this.host.isReachable();
    } catch (e) {
      this.log("warn", "wcsession reachability check failed", { error: String(e) });
      return false;
    }
  }

  /**
   * Live RPC to the watch. Rejects with {@link WCSessionError} when the session is inactive,
   * the watch is unreachable, the reply times out or the payload cannot be serialised.
   */
  async sendMessage(message: WCSessionPayload): Promise<WCSessionPayload> {
    assertPayload(message);
    if (!(await this.host.isReachable())) {
      throw new WCSessionError("watch is not reachable", "unreachable");
    }
    const timer = setTimeout(() => {
      // The timeout fires only if the host did not settle in time; we still let the host reject
      // on its own so the caller sees the real cause when both race.
    }, this.rpcTimeoutMs);
    try {
      const reply = await withTimeout(this.host.sendMessage(message), this.rpcTimeoutMs);
      this.log("debug", "wcsession sendMessage ok", { keys: Object.keys(message) });
      return reply;
    } catch (e) {
      if (e instanceof WCSessionError) throw e;
      if (isTimeoutError(e)) throw new WCSessionError(`sendMessage timed out after ${this.rpcTimeoutMs}ms`, "timeout");
      this.log("warn", "wcsession sendMessage failed", { error: String(e) });
      throw new WCSessionError(String(e), "unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Push the latest snapshot of shared state. Silently drops updates that fail to serialise;
   * returns false when the host reports the update was discarded.
   */
  async updateApplicationContext(context: WCSessionPayload): Promise<boolean> {
    assertPayload(context);
    try {
      const ok = await this.host.updateApplicationContext(context);
      this.log("debug", "wcsession applicationContext updated", { ok, keys: Object.keys(context) });
      return ok;
    } catch (e) {
      this.log("warn", "wcsession applicationContext failed", { error: String(e) });
      return false;
    }
  }

  /**
   * Queue a userInfo dictionary for eventual delivery. Resolves with the transfer identifier
   * the host assigned; rejects only when the payload is invalid or the session is not activated.
   */
  async transferUserInfo(userInfo: WCSessionPayload): Promise<string> {
    assertPayload(userInfo);
    try {
      const id = await this.host.transferUserInfo(userInfo);
      this.log("debug", "wcsession userInfo queued", { id, keys: Object.keys(userInfo) });
      return id;
    } catch (e) {
      this.log("warn", "wcsession transferUserInfo failed", { error: String(e) });
      throw new WCSessionError(String(e), "not-activated");
    }
  }

  /**
   * Transfer a file to the watch. `path` must exist on the iOS device; `meta.kind` is required.
   * Progress callbacks are best-effort — the host may skip them for tiny files.
   */
  async transferFile(
    path: string,
    meta: WCSessionFileMeta,
    onProgress?: (p: WCSessionFileProgress) => void,
  ): Promise<string> {
    if (!path || typeof path !== "string") {
      throw new WCSessionError("file path is required", "file-missing");
    }
    if (!meta || typeof meta.kind !== "string" || !meta.kind) {
      throw new WCSessionError("file meta.kind is required", "invalid-payload");
    }
    try {
      const id = await this.host.transferFile(path, meta, onProgress);
      this.log("info", "wcsession file transferred", { id, kind: meta.kind, size: meta.size });
      return id;
    } catch (e) {
      if (e instanceof WCSessionError) throw e;
      this.log("warn", "wcsession transferFile failed", { error: String(e), path, kind: meta.kind });
      throw new WCSessionError(String(e), "file-missing");
    }
  }
}

function assertPayload(value: unknown): asserts value is WCSessionPayload {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new WCSessionError("payload must be a plain object", "invalid-payload");
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutSentinel(ms)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

class TimeoutSentinel extends Error {
  constructor(ms: number) {
    super(`timed out after ${ms}ms`);
    this.name = "TimeoutSentinel";
  }
}

function isTimeoutError(e: unknown): e is TimeoutSentinel {
  return e instanceof TimeoutSentinel;
}