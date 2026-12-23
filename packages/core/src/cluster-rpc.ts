import { spawn as nodeSpawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, connect, type Server, type Socket } from "node:net";
import { basename, dirname, join, win32 } from "node:path";
import { validRpcAddress } from "@kesher/shared";
import { freePort } from "./llamacpp.js";

/**
 * The helper side of a split model (WORK_LIST "Smart split of one task across connected computers", research
 * gemini-2026-12-01 smart-split, plan step 2). llama.cpp's `rpc-server` has no login of its own, so it is never
 * reachable directly: it listens on this computer's loopback only, behind a small gate (`RpcGate`) that accepts a
 * connection only from the home network or this computer, after a one-line handshake with a token made for this
 * session. The computer that runs the model reaches the gate through `openRpcForward`, a loopback port that does the
 * handshake and then carries the bytes, so `llama-server --rpc 127.0.0.1:<port>` needs no change. Nothing here ever
 * listens on 0.0.0.0, `::` or a public address, and the engine build must be identical on both computers.
 */

/** First word of the handshake line: `KESHER-RPC1 <token>\n`. */
export const RPC_HANDSHAKE = "KESHER-RPC1";
/** The gate gives up on a connection that has not sent its handshake after this long. */
export const HANDSHAKE_TIMEOUT_MS = 3000;
/** At most this many gate connections at once (a split needs one or two). */
export const MAX_GATE_CONNECTIONS = 8;
const MAX_HANDSHAKE_BYTES = 256;

/** A fresh token for one session: 256 random bits, hex. Never stored, never logged. */
export function newSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/** The IPv4 form of an address ("::ffff:1.2.3.4" included), or undefined for anything else. */
function ipv4Of(ip: string): number[] | undefined {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(ip);
  if (!m) return undefined;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : undefined;
}

/** True for this computer's own address (127.0.0.0/8, ::1). */
export function isLoopbackIp(ip: string): boolean {
  return ip === "::1" || ipv4Of(ip)?.[0] === 127;
}

/** True for a home-network address: 10/8, 172.16/12, 192.168/16, link-local 169.254/16 or a tailnet (100.64/10). */
export function isLanIp(ip: string): boolean {
  const p = ipv4Of(ip);
  if (!p) return /^fe80:/i.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip);
  const [a, b] = p as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Checks an address the gate may listen on: an IPv4 literal that is this computer's loopback or a home-network
 * address. Names, `0.0.0.0`, `::` and public addresses are refused, so nothing can open the port to the internet.
 *
 * @param host - The bind address.
 * @returns The same address.
 * @throws When the address is not loopback or a home-network IPv4 literal.
 */
export function assertSafeBind(host: string): string {
  if (!ipv4Of(host) || host.startsWith("::ffff:") || host === "0.0.0.0" || !(isLoopbackIp(host) || isLanIp(host))) throw new Error("rpc gate: refusing to listen on that address");
  return host;
}

/**
 * Whether both computers run the same llama.cpp build (the tag in the engine's `VERSION` file, like `b12110`). Split
 * inference breaks on mixed builds, so anything else is refused with the reason.
 *
 * @param local - This computer's build tag.
 * @param peer - The helper's build tag.
 */
export function engineParity(local: string | undefined, peer: string | undefined): { ok: true; build: string } | { ok: false; why: "unknown-build" | "build-mismatch" } {
  const tag = /^b\d{1,7}$/;
  if (!local || !peer || !tag.test(local) || !tag.test(peer)) return { ok: false, why: "unknown-build" };
  return local === peer ? { ok: true, build: local } : { ok: false, why: "build-mismatch" };
}

/**
 * The `rpc-server` program that ships beside `llama-server` in the same engine folder (so it is the same build).
 * A Windows-style path (`C:\x\llama-server.exe`, `\\pc\share\...`) is read with Windows rules on any computer, so the
 * folder is never lost; any other path follows this computer's own rules.
 *
 * @param llamaServerPath - Path of the installed `llama-server`.
 * @returns Its sibling `rpc-server` path.
 */
export function rpcServerPath(llamaServerPath: string): string {
  const p = /^[A-Za-z]:[\\/]|^\\\\/.test(llamaServerPath) ? win32 : { basename, dirname, join };
  const exe = p.basename(llamaServerPath).toLowerCase().endsWith(".exe") ? ".exe" : "";
  return p.join(p.dirname(llamaServerPath), `rpc-server${exe}`);
}

/** The program's arguments: loopback only, one port. No cache directory, nothing else. */
export function rpcServerArgs(port: number): string[] {
  return ["-H", "127.0.0.1", "-p", String(port)];
}

/** Equal-time comparison of two strings (compared as hashes, so lengths do not leak). */
function sameToken(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

/**
 * Whether a connection from this address may even try the handshake: this computer always (a tunnel arrives from
 * there), a home-network address when `allowIps` is not given or lists it, and nothing else (no public address).
 *
 * @param ip - The connection's remote address.
 * @param allowIps - Optional allow-list of home-network addresses.
 */
export function gateAllows(ip: string | undefined, allowIps?: readonly string[]): boolean {
  if (!ip) return false;
  if (isLoopbackIp(ip)) return true;
  if (!isLanIp(ip)) return false;
  if (!allowIps) return true;
  const v4 = ipv4Of(ip);
  return allowIps.some((x) => x === ip || (!!v4 && x === v4.join(".")));
}

/** Options of the gate. */
export interface RpcGateOptions {
  /** This session's token. */
  token: string;
  /** Where the real rpc-server listens (loopback). */
  target: { host: string; port: number };
  /** Address to listen on: loopback (reached by a tunnel on this computer) or a home-network address. Default loopback. */
  bindHost?: string;
  /** When given, only these home-network addresses may connect (this computer's loopback always may, for the tunnel). */
  allowIps?: readonly string[];
}

/**
 * The authenticated door in front of `rpc-server`. A connection is dropped at once when its address is not this
 * computer or the home network (or not in `allowIps`), or when it does not send `KESHER-RPC1 <token>` within 3 s;
 * after a good handshake the gate answers `OK` and carries bytes both ways.
 */
export class RpcGate {
  private server?: Server;
  private open = new Set<Socket>();

  /** @param o - See `RpcGateOptions`. */
  constructor(private readonly o: RpcGateOptions) {}

  /**
   * Starts listening.
   *
   * @param port - Port to use (0 = any free one).
   * @returns The port and address in use.
   * @throws When the bind address is not safe (see `assertSafeBind`).
   */
  listen(port = 0): Promise<{ host: string; port: number }> {
    const host = assertSafeBind(this.o.bindHost ?? "127.0.0.1");
    return new Promise((done, fail) => {
      const srv = createServer((sock) => this.accept(sock));
      srv.maxConnections = MAX_GATE_CONNECTIONS;
      srv.once("error", fail);
      srv.listen({ host, port }, () => {
        const a = srv.address();
        this.server = srv;
        done({ host, port: typeof a === "object" && a ? a.port : port });
      });
    });
  }

  /** Stops listening and drops every connection. */
  async close(): Promise<void> {
    for (const s of this.open) s.destroy();
    this.open.clear();
    const srv = this.server;
    this.server = undefined;
    if (srv) await new Promise<void>((r) => srv.close(() => r()));
  }

  private accept(sock: Socket): void {
    if (!gateAllows(sock.remoteAddress, this.o.allowIps)) {
      sock.destroy();
      return;
    }
    this.open.add(sock);
    sock.once("close", () => this.open.delete(sock));
    sock.on("error", () => sock.destroy());
    sock.setNoDelay(true);
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => sock.destroy(), HANDSHAKE_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(10);
      if (nl < 0) {
        if (buf.length > MAX_HANDSHAKE_BYTES) sock.destroy();
        return;
      }
      clearTimeout(timer);
      sock.off("data", onData);
      sock.pause();
      const [word, tok = ""] = buf.subarray(0, nl).toString("utf8").trim().split(" ");
      if (word !== RPC_HANDSHAKE || !sameToken(tok, this.o.token)) {
        sock.destroy();
        return;
      }
      const rest = buf.subarray(nl + 1);
      const up = connect({ host: this.o.target.host, port: this.o.target.port });
      this.open.add(up);
      up.once("close", () => {
        this.open.delete(up);
        sock.destroy();
      });
      sock.once("close", () => up.destroy());
      up.on("error", () => up.destroy());
      up.once("connect", () => {
        sock.write("OK\n");
        if (rest.length) up.write(rest);
        sock.pipe(up);
        up.pipe(sock);
      });
    };
    sock.on("data", onData);
    sock.once("close", () => clearTimeout(timer));
  }
}

/**
 * On the computer that runs the model: a loopback port that connects to a helper's gate, does the handshake and then
 * carries the bytes. Give `llama-server` `--rpc 127.0.0.1:<port>` of the returned port.
 *
 * @param remote - The helper's gate (`host:port`, checked), reached through the tunnel or the home network.
 * @param token - The session token the helper gave.
 * @param pairedHosts - Addresses (host part only) of the paired peers; any other host is refused.
 * @returns The local port and a function that closes it.
 * @throws When the helper address is malformed or its host is not a paired peer.
 */
export async function openRpcForward(remote: string, token: string, pairedHosts: readonly string[]): Promise<{ port: number; close: () => Promise<void> }> {
  if (!validRpcAddress(remote)) throw new Error("rpc forward: bad helper address");
  const i = remote.lastIndexOf(":");
  const host = remote.slice(0, i);
  if (!pairedHosts.some((h) => h.toLowerCase() === host.toLowerCase())) throw new Error("rpc forward: host is not a paired peer");
  const port = Number(remote.slice(i + 1));
  const open = new Set<Socket>();
  const srv = createServer((local) => {
    open.add(local);
    local.once("close", () => open.delete(local));
    local.on("error", () => local.destroy());
    local.pause();
    const up = connect({ host, port });
    open.add(up);
    up.once("close", () => {
      open.delete(up);
      local.destroy();
    });
    local.once("close", () => up.destroy());
    up.on("error", () => up.destroy());
    up.setNoDelay(true);
    up.once("connect", () => up.write(`${RPC_HANDSHAKE} ${token}\n`));
    let ack = Buffer.alloc(0);
    const onAck = (chunk: Buffer) => {
      ack = Buffer.concat([ack, chunk]);
      const nl = ack.indexOf(10);
      if (nl < 0) {
        if (ack.length > MAX_HANDSHAKE_BYTES) up.destroy();
        return;
      }
      up.off("data", onAck);
      up.pause();
      if (ack.subarray(0, nl).toString("utf8").trim() !== "OK") {
        up.destroy();
        return;
      }
      const rest = ack.subarray(nl + 1);
      if (rest.length) local.write(rest);
      local.pipe(up);
      up.pipe(local);
    };
    up.on("data", onAck);
  });
  const bound = await new Promise<number>((done, fail) => {
    srv.once("error", fail);
    srv.listen({ host: "127.0.0.1", port: 0 }, () => {
      const a = srv.address();
      done(typeof a === "object" && a ? a.port : 0);
    });
  });
  return {
    port: bound,
    close: async () => {
      for (const s of open) s.destroy();
      await new Promise<void>((r) => srv.close(() => r()));
    },
  };
}

/** The part of a child process the launcher needs (so tests pass a fake). */
export interface RpcChild {
  kill(): void;
  once(event: "exit" | "error", cb: () => void): void;
}

/** What the launcher needs from the system (all replaceable in tests). */
export interface RpcHostDeps {
  spawn: (command: string, args: string[]) => RpcChild;
  freePort: () => Promise<number>;
  exists: (path: string) => boolean;
}

const realDeps: RpcHostDeps = {
  // A small, fixed environment: the helper program needs nothing from the user's own variables (keys, tokens).
  spawn: (command, args) => nodeSpawn(command, args, { stdio: "ignore", windowsHide: true, env: { PATH: process.env.PATH ?? "" } }),
  freePort,
  exists: existsSync,
};

/** What `RpcHost.start` returns to the authenticated caller. */
export interface RpcHostStart {
  /** The gate's address and port (give it to the computer that runs the model, through the tunnel). */
  host: string;
  port: number;
  /** This session's token (shown once, to the caller only). */
  token: string;
  /** The engine build the helper runs. */
  build: string;
}

/**
 * Starts and stops this computer's side of a split: the version-pinned `rpc-server` on loopback plus its gate. One
 * session at a time; a new start replaces the old one. The token lives only in memory.
 */
export class RpcHost {
  private child?: RpcChild;
  private gate?: RpcGate;
  private current?: { host: string; port: number; build: string };

  /** @param deps - System access (tests pass fakes). */
  constructor(private readonly deps: RpcHostDeps = realDeps) {}

  /**
   * Starts the helper.
   *
   * @param o.llamaServerPath - The installed `llama-server` (its folder must hold `rpc-server`).
   * @param o.build - This computer's engine build tag (must look like `b12110`).
   * @param o.peerBuild - The asking computer's build; refused when it differs.
   * @param o.bindHost - Gate address (loopback by default; a home-network address when no tunnel is used).
   * @param o.allowIps - Home-network addresses allowed to connect.
   * @returns The gate's address, the new token and the build.
   * @throws With a short code when the build is unknown or differs, the program is missing, or the address is unsafe.
   */
  async start(o: { llamaServerPath: string; build: string | undefined; peerBuild?: string | undefined; bindHost?: string; allowIps?: readonly string[] }): Promise<RpcHostStart> {
    const parity = engineParity(o.build, o.peerBuild ?? o.build);
    if (!parity.ok) throw new Error(parity.why);
    const bin = rpcServerPath(o.llamaServerPath);
    if (!this.deps.exists(bin)) throw new Error("rpc-server-missing");
    if (o.bindHost) assertSafeBind(o.bindHost);
    await this.stop();
    const token = newSessionToken();
    const target = await this.deps.freePort();
    const child = this.deps.spawn(bin, rpcServerArgs(target));
    // Only the session's own program ends it (an older program exiting after a restart must not stop the new one).
    const ended = () => (this.child === child ? this.stop() : undefined);
    child.once("exit", () => void ended());
    child.once("error", () => void ended());
    this.child = child;
    const gate = new RpcGate({ token, target: { host: "127.0.0.1", port: target }, ...(o.bindHost ? { bindHost: o.bindHost } : {}), ...(o.allowIps ? { allowIps: o.allowIps } : {}) });
    try {
      const at = await gate.listen();
      this.gate = gate;
      this.current = { ...at, build: parity.build };
      return { ...at, token, build: parity.build };
    } catch (e) {
      await this.stop();
      throw e;
    }
  }

  /** Stops the program and closes the gate. */
  async stop(): Promise<void> {
    const { child, gate } = this;
    this.child = undefined;
    this.gate = undefined;
    this.current = undefined;
    try {
      child?.kill();
    } catch {
      // already gone
    }
    await gate?.close();
  }

  /** @returns Whether a session is running, and where (never the token). */
  status(): { running: boolean; host?: string; port?: number; build?: string } {
    return this.current ? { running: true, ...this.current } : { running: false };
  }
}
