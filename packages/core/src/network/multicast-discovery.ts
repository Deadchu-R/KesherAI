/**
 * UDP multicast discovery for Unreal Engine's Python Remote Execution
 * (the `PythonScriptPlugin` with "Enable Remote Execution" on): a running
 * UE4.27 editor listens on the multicast group 239.0.0.1:6766 and answers a
 * JSON `ping` with its `node_id` and `command_endpoint` (the TCP port the
 * remote-execution command channel listens on). Same protocol as
 * `Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/remote_execution.py`.
 */

import { createSocket, type Socket } from "node:dgram";

/** Where a UDP datagram came from. */
export interface DatagramSource {
  /** The sender's IP address. */
  address: string;
  /** The sender's UDP port. */
  port: number;
}

/** The multicast group Unreal's remote execution listens on. */
export const UE_MULTICAST_ADDRESS = "239.0.0.1";
/** The UDP port of that group. */
export const UE_MULTICAST_PORT = 6766;
/** What a remote-execution node answers to a `ping`. */
export const UE_PING = JSON.stringify({ command: "ping" });

/** One discovered Unreal node: who answered, and where its command channel is. */
export interface UeDiscoveryNode {
  /** The node's own id, as Unreal reported it (`node_id`). */
  nodeId: string;
  /** host:port of the node's TCP command endpoint (`command_endpoint`). */
  commandEndpoint: string;
  /** Where the answer came from (the editor computer, when it is not this one). */
  address: string;
  /** The UDP port the answer came from. */
  port: number;
}

/**
 * Sends one multicast `ping` to 239.0.0.1:6766 and collects the answers.
 *
 * @param timeoutMs - How long to listen for answers (default 1500 ms).
 * @returns The Unreal nodes that answered, empty when none did (no editor
 *   with remote execution on, or the multicast group blocked by a firewall/VPN).
 */
export function discoverUeNodes(timeoutMs = 1500): Promise<UeDiscoveryNode[]> {
  return new Promise((resolve) => {
    const found = new Map<string, UeDiscoveryNode>();
    let sock: Socket;
    try {
      sock = createSocket({ type: "udp4", reuseAddr: true });
    } catch (e) {
      resolve([]);
      void e;
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // already closed
      }
      resolve([...found.values()]);
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    sock.on("error", finish);
    sock.on("message", (buf: Buffer, rinfo: DatagramSource) => {
      const node = parseUeAnswer(buf.toString("utf8"), rinfo);
      if (node) found.set(`${node.address}:${node.port}:${node.nodeId}`, node);
    });
    sock.bind(() => {
      try {
        sock.addMembership(UE_MULTICAST_ADDRESS);
        sock.setMulticastTTL(128);
      } catch {
        // no multicast here: the ping below still goes out
      }
      sock.send(UE_PING, UE_MULTICAST_PORT, UE_MULTICAST_ADDRESS, () => undefined);
    });
  });
}

/**
 * Parses one datagram as a remote-execution answer.
 *
 * @param text - The datagram's text.
 * @param rinfo - Where it came from.
 * @returns The node, or undefined when the datagram is not an answer
 *   (another protocol on the group, a malformed packet).
 */
export function parseUeAnswer(text: string, rinfo: { address: string; port: number }): UeDiscoveryNode | undefined {
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof msg !== "object" || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m.command !== "pong" && m.type !== "pong") return undefined;
  const nodeId = typeof m.node_id === "string" ? m.node_id : undefined;
  const endpoint = m.command_endpoint;
  const commandEndpoint = typeof endpoint === "string" ? endpoint : typeof endpoint === "object" && endpoint !== null && typeof (endpoint as Record<string, unknown>).port === "number" ? `127.0.0.1:${(endpoint as Record<string, unknown>).port}` : undefined;
  if (!nodeId || !commandEndpoint) return undefined;
  return { nodeId, commandEndpoint, address: rinfo.address, port: rinfo.port };
}
