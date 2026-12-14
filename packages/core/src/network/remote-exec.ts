/**
 * TCP client for Unreal Engine's Python Remote Execution command channel:
 * after UDP multicast discovery (multicast-discovery.ts) hands us a node's
 * `command_endpoint`, this opens the persistent TCP connection to it and
 * speaks the newline-delimited JSON protocol of
 * `Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/remote_execution.py`
 * (UE4.27): each message one JSON object per line, answers likewise.
 */

import { connect, type Socket } from "node:net";
import { discoverUeNodes, parseUeAnswer, type UeDiscoveryNode } from "./multicast-discovery.js";

/** One answer from the command channel. */
export interface UeExecAnswer {
  /** The raw JSON object Unreal sent back. */
  msg: Record<string, unknown>;
}

/** A running session with one Unreal node's command channel. */
export class UeRemoteSession {
  private sock: Socket;
  private buffer = "";
  private waiters: Array<{ test: (m: Record<string, unknown>) => boolean; res: (m: Record<string, unknown>) => void }> = [];

  private constructor(
    /** The node this session talks to. */
    readonly node: UeDiscoveryNode,
    sock: Socket,
  ) {
    this.sock = sock;
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => this.onData(chunk));
    sock.on("error", () => this.close());
  }

  /**
   * Discovers Unreal nodes by multicast ping and opens a command-channel
   * session to the first one that answers.
   *
   * @param timeoutMs - How long to listen for multicast answers.
   * @returns The session, or undefined when no editor answered.
   */
  static async discover(timeoutMs = 1500): Promise<UeRemoteSession | undefined> {
    const nodes = await discoverUeNodes(timeoutMs);
    const node = nodes[0];
    if (!node) return undefined;
    return UeRemoteSession.connect(node);
  }

  /**
   * Opens the command channel to a discovered node.
   *
   * @param node - From discoverUeNodes (its `command_endpoint` is host:port).
   * @param timeoutMs - Connect timeout (default 5000 ms).
   * @returns The session.
   */
  static connect(node: UeDiscoveryNode, timeoutMs = 5000): Promise<UeRemoteSession> {
    return new Promise((resolve, reject) => {
      const m = /^([^:]+):(\d+)$/.exec(node.commandEndpoint);
      if (!m) {
        reject(new Error(`Bad command_endpoint ${JSON.stringify(node.commandEndpoint)} (want host:port).`));
        return;
      }
      const sock = connect({ host: m[1], port: Number(m[2]) });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`No answer from ${node.commandEndpoint} within ${timeoutMs} ms.`));
      }, timeoutMs);
      sock.once("connect", () => {
        clearTimeout(timer);
        resolve(new UeRemoteSession(node, sock));
      });
      sock.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  /** Sends one command and resolves with the first matching answer. */
  private send(msg: Record<string, unknown>, test: (m: Record<string, unknown>) => boolean, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.res !== done);
        reject(new Error(`The editor did not answer within ${timeoutMs} ms.`));
      }, timeoutMs);
      timer.unref?.();
      const done = (m: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(m);
      };
      this.waiters.push({ test, res: (m) => done(m) });
      this.sock.write(JSON.stringify(msg) + "\n");
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let i: number;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.waiters = this.waiters.filter((w) => {
        if (w.test(msg)) {
          w.res(msg);
          return false;
        }
        return true;
      });
    }
  }

  /**
   * Pings the node over the command channel.
   *
   * @returns The pong message (carries the node's id).
   */
  ping(timeoutMs = 5000): Promise<Record<string, unknown>> {
    return this.send({ command: "ping" }, (m) => m.command === "pong" || m.type === "pong", timeoutMs);
  }

  /**
   * Runs Python code in the running editor.
   *
   * @param code - Python 3.7-compatible code (UE4.27's embedded interpreter).
   * @param timeoutMs - How long to wait for the answer.
   * @returns The answer message (`return_value` / `error` fields as Unreal sends them).
   */
  execute(code: string, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    return this.send({ command: "execute", code }, (m) => m.command === "execute" || "return_value" in m || "error" in m || m.type === "result", timeoutMs);
  }

  /**
   * Asks the editor for its project name and engine version.
   *
   * @returns `{ project, engine }`, or undefined when the answer had neither.
   */
  async sessionInfo(timeoutMs = 15_000): Promise<{ project?: string; engine?: string } | undefined> {
    const code = "import unreal, json\n" +
      "print(json.dumps({'project': unreal.SystemLibrary.get_project_name(), 'engine': unreal.SystemLibrary.get_engine_version()}))";
    const answer = await this.execute(code, timeoutMs);
    const text = String(answer.return_value ?? answer.output ?? answer.result ?? "");
    try {
      const m = JSON.parse(text) as Record<string, unknown>;
      return { project: typeof m.project === "string" ? m.project : undefined, engine: typeof m.engine === "string" ? m.engine : undefined };
    } catch {
      return undefined;
    }
  }

  /** Closes the command channel. */
  close(): void {
    try {
      this.sock.destroy();
    } catch {
      // already closed
    }
  }
}

export { discoverUeNodes, parseUeAnswer, type UeDiscoveryNode };
