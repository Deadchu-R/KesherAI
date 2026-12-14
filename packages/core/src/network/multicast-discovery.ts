import { createSocket, type RemoteInfo } from "node:dgram";

/**
 * UDP multicast discovery for Unreal's Python Remote Execution (the
 * `PythonScriptPlugin` of UE4.27 and up): a `Ping` datagram to 239.0.0.1:6766,
 * which a running editor answers with a `Pong` naming its TCP command endpoint.
 *
 * Every message is a 12-byte little-endian header — magic (u32), version (u8),
 * message type (u8), reserved (u16), body size (u32) — followed by the UTF-8
 * JSON body, the layout of Epic's `remote_execution.py`
 * (`Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/`).
 */

/** The multicast group and UDP port a running Unreal editor answers discovery on. */
export const UE_MULTICAST = { group: "239.0.0.1", port: 6766 } as const;

/** The message types of the Python Remote Execution protocol. */
export const UE_MESSAGE_TYPE = {
  invalid: 0,
  openConnection: 1,
  closeConnection: 2,
  command: 3,
  commandResult: 4,
  commandResultWithOutput: 5,
  ping: 6,
  pong: 7,
  event: 8,
} as const;

/** Magic number at the start of every message (`PythonRemoteExecution.cpp`). */
const MAGIC = 0xc0deface;

/** Protocol version the editor expects in the header. */
const VERSION = 1;

/** Header size in bytes: magic, version, type, reserved, body size. */
const HEADER_SIZE = 12;

/** One message of the protocol: its type number and its parsed JSON body. */
export interface UeMessage {
  /** One of {@link UE_MESSAGE_TYPE}. */
  type: number;
  /** The JSON body the message carried, or the raw text when it was not JSON. */
  body: unknown;
}

/** An editor found by discovery: the node id it reported and where its command endpoint listens. */
export interface UeNode {
  /** The node id the editor wrote in its pong. */
  nodeId: string;
  /** Host of the editor's TCP command endpoint. */
  host: string;
  /** Port of the editor's TCP command endpoint. */
  port: number;
}

/**
 * Packs one protocol message: header plus UTF-8 body.
 *
 * @param type - One of {@link UE_MESSAGE_TYPE}.
 * @param body - The JSON body; a string is sent as its own text.
 * @returns The framed bytes to write to the socket.
 */
export function packUeMessage(type: number, body: unknown): Buffer {
  const text = typeof body === "string" ? body : JSON.stringify(body ?? {});
  const bytes = Buffer.from(text, "utf8");
  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt32LE(MAGIC, 0);
  header.writeUInt8(VERSION, 4);
  header.writeUInt8(type, 5);
  header.writeUInt16LE(0, 6);
  header.writeUInt32LE(bytes.length, 8);
  return Buffer.concat([header, bytes]);
}

/**
 * Reads the next message from bytes already read: a whole datagram, or the
 * front of a TCP stream buffer.
 *
 * @param buf - The bytes read so far.
 * @param offset - Where the message should start.
 * @returns The message and how many bytes it used, or null when more bytes are needed.
 * @throws When the bytes do not start with the protocol's magic number.
 */
export function parseUeMessage(buf: Buffer, offset = 0): { message: UeMessage; used: number } | null {
  if (buf.length - offset < HEADER_SIZE) return null;
  if (buf.readUInt32LE(offset) !== MAGIC) throw new Error("Not a Python Remote Execution message.");
  const size = buf.readUInt32LE(offset + 8);
  if (buf.length - offset < HEADER_SIZE + size) return null;
  const text = buf.subarray(offset + HEADER_SIZE, offset + HEADER_SIZE + size).toString("utf8");
  let body: unknown;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { message: { type: buf.readUInt8(offset + 5), body }, used: HEADER_SIZE + size };
}

/**
 * The TCP endpoint a pong reported: a `"host:port"` string, a `[host, port]`
 * pair or a `{host, port}` / `{address, port}` object.
 *
 * @param endpoint - Whatever the pong carried as `command_endpoint`.
 * @returns The endpoint, or undefined when it could not be read.
 */
function endpointOf(endpoint: unknown): { host: string; port: number } | undefined {
  if (typeof endpoint === "string") {
    const m = /^(.*):(\d+)$/.exec(endpoint.trim());
    if (m && m[1] !== undefined && m[2] !== undefined) return { host: m[1].replace(/^\[|\]$/g, ""), port: Number(m[2]) };
    return undefined;
  }
  if (Array.isArray(endpoint) && typeof endpoint[0] === "string" && typeof endpoint[1] === "number") return { host: endpoint[0], port: endpoint[1] };
  if (endpoint && typeof endpoint === "object") {
    const e = endpoint as Record<string, unknown>;
    const host = typeof e.host === "string" ? e.host : typeof e.address === "string" ? e.address : undefined;
    const port = typeof e.port === "number" ? e.port : undefined;
    if (host !== undefined && port !== undefined) return { host, port };
  }
  return undefined;
}

/**
 * Reads a node out of a pong, falling back to where the datagram came from
 * when the pong did not carry a usable command endpoint.
 *
 * @param body - The pong's JSON body.
 * @param from - The address the datagram came from.
 * @returns The node, or undefined when the body was not an object.
 */
function nodeFromPong(body: unknown, from: RemoteInfo): UeNode | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  const nodeId = typeof b.node_id === "string" ? b.node_id : typeof b.nodeId === "string" ? b.nodeId : `${from.address}:${from.port}`;
  const endpoint = endpointOf(b.command_endpoint ?? b.commandEndpoint) ?? { host: from.address, port: UE_MULTICAST.port };
  return { nodeId, ...endpoint };
}

/**
 * Asks running Unreal editors to identify themselves: sends a `Ping` to the
 * multicast group until one answers, then returns the nodes their pongs named
 * (a short grace period lets a second editor answer too).
 *
 * @param timeoutMs - How long to wait for an answer at all; default 1500.
 * @returns The editors that answered, empty when none did.
 */
export function discoverUeNodes(timeoutMs = 1500): Promise<UeNode[]> {
  return new Promise((resolve) => {
    const sock = createSocket({ type: "udp4", reuseAddr: true });
    const nodes = new Map<string, UeNode>();
    let pingTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;
    let listening = false;
    let triedFallback = false;
    let done = false;

    const finish = (): void => {
      if (done) return;
      done = true;
      if (pingTimer) clearInterval(pingTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (deadline) clearTimeout(deadline);
      try {
        sock.close();
      } catch {
        // already closed
      }
      resolve([...nodes.values()]);
    };
    const deadline = setTimeout(finish, timeoutMs);

    const sendPing = (): void => {
      sock.send(packUeMessage(UE_MESSAGE_TYPE.ping, {}), UE_MULTICAST.port, UE_MULTICAST.group, () => undefined);
    };

    sock.on("message", (buf, rinfo) => {
      let parsed: { message: UeMessage; used: number } | null;
      try {
        parsed = parseUeMessage(buf);
      } catch {
        return; // somebody else's multicast traffic
      }
      if (!parsed || parsed.message.type !== UE_MESSAGE_TYPE.pong) return;
      const node = nodeFromPong(parsed.message.body, rinfo);
      if (!node) return;
      nodes.set(`${node.host}:${node.port}:${node.nodeId}`, node);
      if (!graceTimer) graceTimer = setTimeout(finish, 200);
    });

    sock.on("error", () => {
      if (!listening && !triedFallback) {
        // The multicast port is taken (an editor holds it): listen on any port
        // instead, which still catches the unicast half of the replies.
        triedFallback = true;
        try {
          sock.bind(0);
          return;
        } catch {
          // fall through
        }
      }
      finish();
    });

    sock.once("listening", () => {
      listening = true;
      try {
        sock.addMembership(UE_MULTICAST.group);
      } catch {
        // no multicast route here: sending may still reach a local editor
      }
      sendPing();
      pingTimer = setInterval(sendPing, 400);
    });

    sock.bind(UE_MULTICAST.port);
  });
}
