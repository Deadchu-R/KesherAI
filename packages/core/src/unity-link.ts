import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { CompilerMessage } from "./unity-hub.js";

/**
 * KesherLink, Node side (docs/RESEARCH_LOG.md "30.11 Unity fast path (Gemini)"): a TCP server on 127.0.0.1 that
 * Unity's `KesherLink.cs` editor script connects OUT to. Unity pushes its state (compiling, reloading, ready + the
 * compile errors) the moment it changes, so KesherAI waits on an event instead of the model polling `unity_status`;
 * KesherAI sends commands back (refresh, save the scene, screenshot, add a package), which Unity runs on its main thread.
 *
 * Protocol: one JSON object per line (UTF-8, `\n`), at most {@link MAX_LINE} bytes. The first line from Unity must be
 * `{"type":"hello","token":"…","project":"…"}` with this session's token, within {@link HELLO_MS}; anything else closes
 * the socket. Only loopback connections are kept. Then Unity sends `{"type":"state","state":…,"errors":[…]}` and
 * `{"type":"result","id":n,"ok":true,"result":…}`; KesherAI sends `{"type":"cmd","id":n,"cmd":"…",…args}`.
 */

/** The longest line either side may send (a screenshot travels as a file, not in a line). */
export const MAX_LINE = 1024 * 1024;
/** How long a new connection has to say hello. */
export const HELLO_MS = 5000;

/** What the editor is doing. */
export type LinkState = "compiling" | "reloading" | "ready";

/** One message from Unity. */
export type LinkMessage =
  | { type: "hello"; token: string; project: string; version?: string }
  | { type: "state"; state: LinkState; errors?: CompilerMessage[] }
  | { type: "result"; id: number; ok: boolean; result?: unknown; error?: string };

/**
 * Splits a byte stream into lines (Unity may send half a line or many at once).
 * Refuses a line longer than {@link MAX_LINE}.
 */
export class LineReader {
  private buf = "";
  /** @param onLine - Called with each whole line (without `\n`, `\r` trimmed). */
  constructor(private readonly onLine: (line: string) => void) {}

  /**
   * Adds received text.
   *
   * @throws Error when a line grows past the limit (the caller closes the socket).
   */
  push(chunk: string): void {
    this.buf += chunk;
    let at: number;
    while ((at = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, at).replace(/\r$/, "");
      this.buf = this.buf.slice(at + 1);
      if (line.trim()) this.onLine(line);
    }
    if (this.buf.length > MAX_LINE) throw new Error("Line too long.");
  }
}

/** Whether an address is this computer (IPv4, IPv6, or IPv4 mapped into IPv6). */
export function isLoopback(address: string | undefined): boolean {
  return !!address && (address === "::1" || /^(::ffff:)?127\./.test(address));
}

/** Compares a token without leaking its length or content through timing. */
export function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A project folder as a map key (case-insensitive on Windows, slashes and trailing separators do not matter). */
export const projectKey = (p: string) => {
  const r = resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? r.toLowerCase() : r;
};

/** The last state Unity pushed for one project. */
interface ProjectLink {
  socket?: Socket;
  state?: LinkState;
  errors: CompilerMessage[];
  /** How many "ready" pushes came (a wait for "the next ready" compares with this). */
  readies: number;
  waiters: Array<() => void>;
}

/** What a wait for the editor returns. */
export interface ReadyResult {
  state: LinkState | "timeout";
  errors: CompilerMessage[];
  /** Where the answer came from: the live bridge or the file fallback. */
  via: "link" | "file" | "none";
}

/** The fallback file KesherLink.cs writes into the project (`Temp/kesher_ready.json`). */
export const READY_FILE = join("Temp", "kesher_ready.json");
/** The file KesherAI writes so an editor opened without the arguments can find the port (`Temp/kesher_link.json`). */
export const ENDPOINT_FILE = join("Temp", "kesher_link.json");
/**
 * A stable connector descriptor the local agent runtime reads to reach this KesherAI instance
 * (`bridge.json` at the project root). Same payload as {@link ENDPOINT_FILE}, written at the same time.
 */
export const BRIDGE_FILE = "bridge.json";

/**
 * The loopback server. One per KesherAI process; projects connect to it as their editors start or reload.
 */
export class UnityLink {
  readonly token = randomBytes(24).toString("hex");
  private server?: Server;
  private portValue = 0;
  private readonly links = new Map<string, ProjectLink>();
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; key: string }>();
  private nextId = 1;

  /** The port, once started (0 before). */
  get port(): number {
    return this.portValue;
  }

  /** Starts listening on 127.0.0.1 on a free port (once; later calls return the same port). */
  async start(): Promise<number> {
    if (this.server) return this.portValue;
    const server = createServer((s) => this.accept(s));
    this.server = server;
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => ok());
    });
    const addr = server.address();
    this.portValue = typeof addr === "object" && addr ? addr.port : 0;
    return this.portValue;
  }

  /** Stops listening and closes every connection. */
  async stop(): Promise<void> {
    for (const l of this.links.values()) l.socket?.destroy();
    await new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
    this.server = undefined;
  }

  private link(key: string): ProjectLink {
    let l = this.links.get(key);
    if (!l) this.links.set(key, (l = { errors: [], readies: 0, waiters: [] }));
    return l;
  }

  /**
   * Takes one connection (public for tests with a fake socket): loopback only, hello with the token first.
   *
   * @param socket - The new connection.
   */
  accept(socket: Pick<Socket, "on" | "write" | "destroy" | "setEncoding" | "remoteAddress">): void {
    if (!isLoopback(socket.remoteAddress)) return void socket.destroy();
    socket.setEncoding("utf8");
    let key: string | undefined;
    const hello = setTimeout(() => !key && socket.destroy(), HELLO_MS);
    const reader = new LineReader((line) => {
      let msg: LinkMessage;
      try {
        msg = JSON.parse(line) as LinkMessage;
      } catch {
        return void socket.destroy();
      }
      if (!key) {
        if (msg.type !== "hello" || !tokenMatches(this.token, msg.token) || typeof msg.project !== "string" || !msg.project) return void socket.destroy();
        clearTimeout(hello);
        key = projectKey(msg.project);
        const l = this.link(key);
        if (l.socket && l.socket !== socket) l.socket.destroy();
        l.socket = socket as Socket;
        return;
      }
      this.onMessage(key, msg);
    });
    socket.on("data", (d: string | Buffer) => {
      try {
        reader.push(String(d));
      } catch {
        socket.destroy();
      }
    });
    socket.on("close", () => {
      clearTimeout(hello);
      if (!key) return;
      const l = this.link(key);
      if (l.socket !== socket) return;
      l.socket = undefined;
      // A domain reload closes the socket on purpose (state "reloading" came first); the script connects again.
      for (const [id, p] of this.pending) {
        if (p.key !== key) continue;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new Error("Unity closed the connection (domain reload or exit) before it answered."));
      }
    });
    socket.on("error", () => undefined);
  }

  private onMessage(key: string, msg: LinkMessage): void {
    const l = this.link(key);
    if (msg.type === "state" && (msg.state === "compiling" || msg.state === "reloading" || msg.state === "ready")) {
      l.state = msg.state;
      if (msg.state === "compiling") l.errors = [];
      if (Array.isArray(msg.errors)) l.errors = msg.errors.slice(0, 50);
      if (msg.state === "ready") {
        l.readies++;
        const w = l.waiters.splice(0);
        for (const f of w) f();
      }
    } else if (msg.type === "result" && typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p || p.key !== key) return;
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(typeof msg.error === "string" ? msg.error.slice(0, 2000) : "Unity refused the command."));
    }
  }

  /** @returns How many connected editors are compiling or reloading now (the update waits for them). */
  busyCount(): number {
    return [...this.links.values()].filter((l) => !!l.socket && (l.state === "compiling" || l.state === "reloading")).length;
  }

  /** Whether the project's editor is connected now. */
  connected(project: string): boolean {
    return !!this.links.get(projectKey(project))?.socket;
  }

  /** The project's last pushed state and errors. */
  status(project: string): { connected: boolean; state?: LinkState; errors: CompilerMessage[]; readies: number } {
    const l = this.links.get(projectKey(project));
    return { connected: !!l?.socket, ...(l?.state ? { state: l.state } : {}), errors: l?.errors ?? [], readies: l?.readies ?? 0 };
  }

  /**
   * Waits until the editor is ready: at once when it already is (and `after` is not given), else on the next "ready"
   * push. Without a live link, the fallback file `Temp/kesher_ready.json` is read every second.
   *
   * @param project - The project folder.
   * @param opts.timeoutMs - Give up after this long (default 5 minutes).
   * @param opts.after - Wait for a ready push newer than this count (from {@link status}), e.g. after a refresh.
   * @param opts.since - For the file fallback: only a file written after this time (ms) counts.
   */
  async waitReady(project: string, opts: { timeoutMs?: number; after?: number; since?: number } = {}): Promise<ReadyResult> {
    const key = projectKey(project);
    const l = this.link(key);
    const done = () => (opts.after === undefined ? l.state === "ready" : l.readies > opts.after);
    if (done()) return { state: "ready", errors: l.errors, via: "link" };
    const timeoutMs = opts.timeoutMs ?? 300_000;
    return new Promise<ReadyResult>((ok) => {
      let finished = false;
      const finish = (r: ReadyResult) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearInterval(poll);
        const i = l.waiters.indexOf(onReady);
        if (i >= 0) l.waiters.splice(i, 1);
        ok(r);
      };
      const onReady = () => done() && finish({ state: "ready", errors: l.errors, via: "link" });
      l.waiters.push(onReady);
      const timer = setTimeout(() => finish({ state: "timeout", errors: l.errors, via: l.socket ? "link" : "none" }), timeoutMs);
      const poll = setInterval(() => {
        if (l.socket) return;
        void readReadyFile(project).then((f) => {
          if (f && f.state === "ready" && f.at >= (opts.since ?? 0)) finish({ state: "ready", errors: f.errors, via: "file" });
        });
      }, 1000);
    });
  }

  /**
   * Sends a command to the project's editor and waits for its answer.
   *
   * @param project - The project folder.
   * @param cmd - The command name (KesherLink.cs runs it on Unity's main thread).
   * @param args - Flat arguments (strings, numbers, string arrays).
   * @param timeoutMs - Give up after this long (default 2 minutes).
   * @throws Error when the editor is not connected, refuses, or does not answer in time.
   */
  send<T = unknown>(project: string, cmd: string, args: Record<string, unknown> = {}, timeoutMs = 120_000): Promise<T> {
    const key = projectKey(project);
    const socket = this.links.get(key)?.socket;
    if (!socket) return Promise.reject(new Error("Unity's KesherLink is not connected for this project."));
    const id = this.nextId++;
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => (this.pending.delete(id), fail(new Error(`Unity did not answer ${cmd} within ${Math.round(timeoutMs / 1000)} s.`))), timeoutMs);
      this.pending.set(id, { resolve: ok as (v: unknown) => void, reject: fail, timer, key });
      socket.write(`${JSON.stringify({ ...args, type: "cmd", id, cmd })}\n`);
    });
  }
}

/** Reads `Temp/kesher_ready.json` ({state, errors, at}); undefined when missing or broken. */
export async function readReadyFile(project: string): Promise<{ state: LinkState; errors: CompilerMessage[]; at: number } | undefined> {
  try {
    const v = JSON.parse(await readFile(join(project, READY_FILE), "utf8")) as { state?: unknown; errors?: unknown; at?: unknown };
    if (v.state !== "ready" && v.state !== "compiling" && v.state !== "reloading") return undefined;
    return { state: v.state, errors: Array.isArray(v.errors) ? (v.errors as CompilerMessage[]).slice(0, 50) : [], at: typeof v.at === "number" ? v.at : 0 };
  } catch {
    return undefined;
  }
}
