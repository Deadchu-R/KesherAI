/**
 * A small typed message bridge between the window process (Electron's main process) and the server process
 * (server-host.ts). Both sides use the same class over their own port: Electron's `utilityProcess` on the window
 * side, `process.parentPort` on the server side, and a pair of fakes in the tests.
 *
 * Three kinds of message:
 * - a request (`req`), answered once by the other side's handler (`res`), or failed by a timeout;
 * - an event (`ev`), one way, no answer;
 * - nothing else: an unknown message is ignored, so an old and a new copy never crash each other.
 *
 * No Electron import here: the module runs in both processes and in plain Node tests.
 */

import { bigPayloadLine } from "./perf-watch.js";

/** The part of a message channel the bridge uses. */
export interface BridgePort {
  /** Sends one message (structured clone: plain objects, arrays, strings, numbers, Uint8Array). */
  post(message: unknown): void;
  /** Calls `fn` for every message from the other side; returns a function that stops it. */
  onMessage(fn: (message: unknown) => void): () => void;
}

/** A request the other side did not answer in time (it is busy, stuck or gone). */
export class BridgeTimeout extends Error {
  /**
   * @param type - The request's type.
   * @param ms - How long it waited.
   */
  constructor(readonly type: string, readonly ms: number) {
    super(`No answer to "${type}" within ${Math.round(ms / 1000)} s.`);
    this.name = "BridgeTimeout";
  }
}

/** The bridge was closed (the other process ended) before the answer came. */
export class BridgeClosed extends Error {
  constructor(type: string) {
    super(`The other process ended before it answered "${type}".`);
    this.name = "BridgeClosed";
  }
}

type Wire =
  | { k: "req"; id: number; t: string; p: unknown }
  | { k: "res"; id: number; ok: true; v: unknown }
  | { k: "res"; id: number; ok: false; e: string }
  | { k: "ev"; t: string; p: unknown };

/** Whether a message is one of the bridge's own (anything else on the port is left to others). */
function isWire(m: unknown): m is Wire {
  if (!m || typeof m !== "object") return false;
  const k = (m as { k?: unknown }).k;
  return k === "req" || k === "res" || k === "ev";
}

/** How long a request waits by default. */
export const DEFAULT_REQUEST_MS = 15_000;

/**
 * One side of the bridge.
 *
 * @example
 * const b = new IpcBridge(port);
 * b.handle("ping", () => "pong");
 * await b.request<string>("ping", undefined, { timeoutMs: 2000 });
 */
export class IpcBridge {
  private nextId = 1;
  private readonly pending = new Map<number, { type: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly handlers = new Map<string, (payload: unknown) => unknown>();
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  private readonly stop: () => void;
  private closed = false;

  /**
   * @param port - The message channel to the other process.
   * @param timers - Timer functions (tests pass their own).
   * @param watch.onBig - Gets a log line for every sent payload over 64 KB (perf-watch.ts); big copies stall both sides.
   */
  constructor(
    private readonly port: BridgePort,
    private readonly timers: { set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>; clear: (t: ReturnType<typeof setTimeout>) => void } = { set: setTimeout, clear: clearTimeout },
    private readonly watch: { onBig?: (line: string) => void } = {},
  ) {
    this.stop = port.onMessage((m) => this.receive(m));
  }

  /**
   * Answers one request type. A handler that throws (or rejects) sends the error's message back.
   *
   * @param type - The request type, e.g. `"pane"`.
   * @param fn - Gets the payload, returns the answer (or a promise of it).
   */
  handle<P = unknown, R = unknown>(type: string, fn: (payload: P) => R | Promise<R>): void {
    this.handlers.set(type, fn as (payload: unknown) => unknown);
  }

  /**
   * Listens to one event type.
   *
   * @param type - The event type.
   * @param fn - Gets the event's payload.
   * @returns A function that stops listening.
   */
  on<P = unknown>(type: string, fn: (payload: P) => void): () => void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn as (payload: unknown) => void);
    this.listeners.set(type, set);
    return () => set.delete(fn as (payload: unknown) => void);
  }

  /**
   * Sends a one-way event (nothing is sent once the bridge is closed).
   *
   * @param type - The event type.
   * @param payload - Its data.
   */
  emit(type: string, payload?: unknown): void {
    if (this.closed) return;
    this.flagBig(type, payload);
    this.safePost({ k: "ev", t: type, p: payload });
  }

  /**
   * Asks the other side and waits for its answer.
   *
   * @param type - The request type.
   * @param payload - Its data.
   * @param o.timeoutMs - How long to wait (default {@link DEFAULT_REQUEST_MS}); 0: no limit.
   * @returns The answer.
   * @throws BridgeTimeout when no answer came in time; BridgeClosed when the bridge closed; Error with the other side's message.
   */
  request<R = unknown>(type: string, payload?: unknown, o: { timeoutMs?: number } = {}): Promise<R> {
    if (this.closed) return Promise.reject(new BridgeClosed(type));
    const id = this.nextId++;
    this.flagBig(type, payload);
    const ms = o.timeoutMs ?? DEFAULT_REQUEST_MS;
    return new Promise<R>((resolve, reject) => {
      const timer = ms > 0 ? this.timers.set(() => {
        this.pending.delete(id);
        reject(new BridgeTimeout(type, ms));
      }, ms) : (undefined as unknown as ReturnType<typeof setTimeout>);
      this.pending.set(id, { type, resolve: resolve as (v: unknown) => void, reject, timer });
      if (!this.safePost({ k: "req", id, t: type, p: payload })) {
        this.settle(id);
        reject(new BridgeClosed(type));
      }
    });
  }

  /** How many requests wait for an answer (for the log and the tests). */
  get waiting(): number {
    return this.pending.size;
  }

  /** Closes the bridge: every waiting request fails with {@link BridgeClosed}, later messages are ignored. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    for (const [id, p] of [...this.pending]) {
      this.settle(id);
      p.reject(new BridgeClosed(p.type));
    }
  }

  private settle(id: number): void {
    const p = this.pending.get(id);
    if (!p) return;
    if (p.timer !== undefined) this.timers.clear(p.timer);
    this.pending.delete(id);
  }

  /** Writes the big-payload line when a sent payload is over 64 KB (only when someone listens). */
  private flagBig(type: string, payload: unknown): void {
    if (!this.watch.onBig || payload === undefined) return;
    const line = bigPayloadLine("send", type, payload);
    if (line) this.watch.onBig(line);
  }

  private safePost(m: Wire): boolean {
    try {
      this.port.post(m);
      return true;
    } catch {
      return false;
    }
  }

  private receive(m: unknown): void {
    if (this.closed || !isWire(m)) return;
    if (m.k === "res") {
      const p = this.pending.get(m.id);
      if (!p) return; // answered after its timeout: dropped
      this.settle(m.id);
      if (m.ok) p.resolve(m.v);
      else p.reject(new Error(m.e));
      return;
    }
    if (m.k === "ev") {
      for (const fn of this.listeners.get(m.t) ?? []) {
        try {
          fn(m.p);
        } catch {
          // a listener's fault never stops the bridge
        }
      }
      return;
    }
    const fn = this.handlers.get(m.t);
    if (!fn) {
      this.safePost({ k: "res", id: m.id, ok: false, e: `Nothing answers "${m.t}" here.` });
      return;
    }
    void Promise.resolve()
      .then(() => fn(m.p))
      .then(
        (v) => {
          if (!this.closed) this.flagBig(`${m.t} (answer)`, v);
          // An answer that cannot be copied (a function, a native object) is sent as an error, never left unanswered.
          if (!this.closed && !this.safePost({ k: "res", id: m.id, ok: true, v })) this.safePost({ k: "res", id: m.id, ok: false, e: `The answer to "${m.t}" could not be sent.` });
        },
        (err: unknown) => {
          if (!this.closed) this.safePost({ k: "res", id: m.id, ok: false, e: err instanceof Error ? err.message : String(err) });
        },
      );
  }
}

/**
 * Two connected in-memory ports (messages are delivered on the next tick, like a real channel), for tests and for
 * running both sides in one process.
 *
 * @returns The two ends.
 */
export function portPair(): [BridgePort, BridgePort] {
  const fns: [Set<(m: unknown) => void>, Set<(m: unknown) => void>] = [new Set(), new Set()];
  const end = (mine: 0 | 1): BridgePort => ({
    post: (m) => {
      const copy = structuredClone(m);
      queueMicrotask(() => {
        for (const fn of fns[mine === 0 ? 1 : 0]) fn(copy);
      });
    },
    onMessage: (fn) => {
      fns[mine].add(fn);
      return () => fns[mine].delete(fn);
    },
  });
  return [end(0), end(1)];
}
