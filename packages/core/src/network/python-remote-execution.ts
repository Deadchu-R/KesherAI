import { createConnection, type Socket } from "node:net";
import { discoverUeNodes, packUeMessage, parseUeMessage, UE_MESSAGE_TYPE, type UeMessage, type UeNode } from "./multicast-discovery.js";

/**
 * A Python Remote Execution session with a running Unreal editor (UE4.27 and
 * up): a TCP connection to the command endpoint discovery returned, opened
 * with `OpenConnection`, that runs Python inside the editor.
 */

/** What one Python command came back as: the editor's verdict, its printed lines and its result text. */
export interface UeCommandResult {
  /** Whether the command ran without raising. */
  success: boolean;
  /** The lines the command printed, one per line. */
  output: string[];
  /** The result text the editor reported — an exception message when it failed. */
  result: string;
}

/** What {@link connectUeEditor} found: the open session and what the editor said it is. */
export interface UeEditor {
  /** The session; keep it to run more Python and call `close()` when done. */
  session: UeRemoteSession;
  /** The node the session talks to. */
  node: UeNode;
  /** The project the editor has open, read from its own `unreal.Paths.project_dir()`. */
  projectName: string;
  /** The engine version the editor reported, e.g. `4.27.2`. */
  engineVersion: string;
}

/** The Python that asks a UE4.27 editor which project and engine it is: two tagged `print` lines (embedded Python 3.7). */
const IDENTITY_PROBE = [
  "import unreal",
  "print('KESHER_ENGINE=' + unreal.SystemLibrary.get_engine_version())",
  "name = ''",
  "try:",
  "    name = unreal.Paths.project_dir().replace('\\\\', '/').rstrip('/').split('/')[-1]",
  "except Exception:",
  "    pass",
  "print('KESHER_PROJECT=' + name)",
].join("\n");

/** A command waiting for the editor's answer. */
interface PendingCommand {
  /** Resolves with the editor's answer. */
  resolve: (result: UeCommandResult) => void;
  /** Rejects when the wait fails. */
  reject: (error: Error) => void;
  /** The timeout that frees the session when the editor never answers. */
  timer: NodeJS.Timeout;
}

/**
 * Turns a result message's body into a {@link UeCommandResult}, accepting the
 * shapes the editor uses: an object with `success`, `result` and `output`, or
 * plain result text.
 *
 * @param message - The `CommandResult` or `CommandResultWithOutput` message.
 * @returns The parsed answer.
 */
function commandResultOf(message: UeMessage): UeCommandResult {
  const body = message.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    const output = Array.isArray(b.output) ? b.output.filter((line): line is string => typeof line === "string") : typeof b.output === "string" ? [b.output] : [];
    return { success: b.success !== false, output, result: typeof b.result === "string" ? b.result : "" };
  }
  const text = typeof body === "string" ? body : "";
  return { success: true, output: text ? [text] : [], result: text };
}

/**
 * Reads the probe's tagged lines out of a command result.
 *
 * @param result - The editor's answer to {@link IDENTITY_PROBE}.
 * @returns The engine version and project name it printed, when present.
 */
function identityOf(result: UeCommandResult): { engineVersion: string | undefined; projectName: string | undefined } {
  let engineVersion: string | undefined;
  let projectName: string | undefined;
  for (const line of [...result.output, result.result]) {
    const engine = /^KESHER_ENGINE=(.*)$/.exec(line);
    if (engine && engine[1]) engineVersion = engine[1].trim();
    const project = /^KESHER_PROJECT=(.*)$/.exec(line);
    if (project && project[1]) projectName = project[1].trim();
  }
  return { engineVersion, projectName };
}

/**
 * An open Python Remote Execution session with one editor: one command runs
 * at a time, and the connection stays until `close()`.
 */
export class UeRemoteSession {
  private sock: Socket;
  private node: UeNode;
  private buffer: Buffer = Buffer.alloc(0);
  private pending: PendingCommand | undefined;
  private closed = false;

  /**
   * Wraps a connected socket and tells the editor the session is open.
   *
   * @param sock - The connected TCP socket.
   * @param node - The editor node it talks to.
   */
  private constructor(sock: Socket, node: UeNode) {
    this.sock = sock;
    this.node = node;
    sock.on("data", (chunk: Buffer) => this.onData(chunk));
    sock.on("error", () => this.fail(new Error(`The connection to ${node.host}:${node.port} failed.`)));
    sock.on("close", () => this.fail(new Error("The editor closed the connection.")));
  }

  /** The editor this session talks to. */
  get editor(): UeNode {
    return this.node;
  }

  /**
   * Connects to a node's TCP command endpoint and opens the session on it.
   *
   * @param node - A node returned by `discoverUeNodes`.
   * @param timeoutMs - How long to wait for the TCP connection; default 5000.
   * @returns The open session.
   * @throws When the editor cannot be reached in time.
   */
  static async connect(node: UeNode, timeoutMs = 5000): Promise<UeRemoteSession> {
    const sock = createConnection({ host: node.host, port: node.port });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`Timed out connecting to ${node.host}:${node.port}.`));
      }, timeoutMs);
      sock.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      sock.once("error", (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const session = new UeRemoteSession(sock, node);
    session.send(UE_MESSAGE_TYPE.openConnection, {});
    return session;
  }

  /**
   * Runs Python in the editor and waits for its answer.
   *
   * @param code - Python source, as the editor's embedded interpreter runs it.
   * @param timeoutMs - How long to wait for the answer; default 30000.
   * @returns What the editor reported.
   * @throws When the session is busy, closed or the editor does not answer in time.
   */
  runPython(code: string, timeoutMs = 30000): Promise<UeCommandResult> {
    if (this.closed) return Promise.reject(new Error("The session is closed."));
    if (this.pending) return Promise.reject(new Error("Another command is still running."));
    return new Promise<UeCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = undefined;
        reject(new Error("Timed out waiting for the editor's command result."));
      }, timeoutMs);
      this.pending = { resolve, reject, timer };
      this.send(UE_MESSAGE_TYPE.command, { command: code, unattended: false });
    });
  }

  /**
   * Closes the session: tells the editor goodbye and drops the connection.
   */
  close(): void {
    if (this.closed) return;
    try {
      this.send(UE_MESSAGE_TYPE.closeConnection, {});
    } catch {
      // the connection is already gone
    }
    this.closed = true;
    this.clearPending(new Error("The session was closed."));
    try {
      this.sock.end();
    } catch {
      // the connection is already gone
    }
  }

  /**
   * Writes one framed message to the editor.
   *
   * @param type - One of `UE_MESSAGE_TYPE`.
   * @param body - The JSON body to send.
   */
  private send(type: number, body: unknown): void {
    this.sock.write(packUeMessage(type, body));
  }

  /**
   * Handles bytes arriving from the editor: keeps the partial message and
   * dispatches every complete one.
   *
   * @param chunk - The bytes that just arrived.
   */
  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    for (;;) {
      let parsed: { message: UeMessage; used: number } | null;
      try {
        parsed = parseUeMessage(this.buffer);
      } catch {
        this.fail(new Error("The editor sent bytes that are not a Python Remote Execution message."));
        return;
      }
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.used);
      this.handle(parsed.message);
    }
  }

  /**
   * Acts on one message from the editor: answers the command waiting for it.
   *
   * @param message - The parsed message.
   */
  private handle(message: UeMessage): void {
    if (message.type !== UE_MESSAGE_TYPE.commandResult && message.type !== UE_MESSAGE_TYPE.commandResultWithOutput) return;
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.resolve(commandResultOf(message));
  }

  /**
   * Fails the session: no more commands, and the waiting one rejects.
   *
   * @param error - Why the session is over.
   */
  private fail(error: Error): void {
    this.closed = true;
    this.clearPending(error);
    try {
      this.sock.destroy();
    } catch {
      // the connection is already gone
    }
  }

  /**
   * Rejects the command waiting for an answer, if there is one.
   *
   * @param error - Why its wait is over.
   */
  private clearPending(error: Error): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.reject(error);
  }
}

/**
 * Finds a running Unreal editor by UDP multicast discovery (239.0.0.1:6766),
 * opens a Python Remote Execution session with it and asks it which project
 * and engine it is — the UE4.27 editor automation entry point.
 *
 * @param options - Discovery and command timeouts in milliseconds.
 * @returns The session, plus the project name and engine version the editor reported.
 * @throws When no editor answers the ping, the TCP session fails, or the probe
 *   does not come back with both values.
 */
export async function connectUeEditor(options: { discoverTimeoutMs?: number; commandTimeoutMs?: number } = {}): Promise<UeEditor> {
  const nodes = await discoverUeNodes(options.discoverTimeoutMs);
  const node = nodes[0];
  if (!node) throw new Error("No Unreal editor answered the multicast ping on 239.0.0.1:6766 (is remote execution enabled in the editor?).");
  const session = await UeRemoteSession.connect(node);
  let result: UeCommandResult;
  try {
    result = await session.runPython(IDENTITY_PROBE, options.commandTimeoutMs);
  } catch (error) {
    session.close();
    throw error;
  }
  const identity = identityOf(result);
  if (!identity.engineVersion || !identity.projectName) {
    session.close();
    throw new Error(`The editor did not report its project and engine: ${result.result || result.output.join(" / ") || "no answer"}`);
  }
  return { session, node, projectName: identity.projectName, engineVersion: identity.engineVersion };
}
