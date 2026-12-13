import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";

/**
 * Builds a Wake-on-LAN magic packet for the given MAC address.
 * Format: 6 bytes of 0xFF followed by the MAC repeated 16 times (102 bytes total).
 * Accepts MACs with `:`, `-` or no separator, case-insensitive.
 *
 * @param mac - The target computer's MAC address.
 * @returns The 102-byte magic packet.
 * @throws When the MAC cannot be parsed into six octets.
 */
export function buildMagicPacket(mac: string): Buffer {
  const hex = mac.replace(/[:-]/g, "").toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(hex)) throw new Error(`Invalid MAC: ${mac}`);
  const header = Buffer.alloc(6, 0xff);
  const body = Buffer.from(hex.repeat(16), "hex");
  return Buffer.concat([header, body]);
}

/** One network interface that can carry a WoL broadcast. */
export interface WolInterface {
  address: string;
  broadcast: string;
  mac: string;
}

/**
 * The IPv4 interfaces on this computer that have a MAC and a computable
 * broadcast address — the ones a magic packet can go out on.
 */
export function wolInterfaces(): WolInterface[] {
  const out: WolInterface[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (!a || a.family !== "IPv4" || a.internal || !a.mac || !a.netmask) continue;
      const ip = a.address.split(".").map(Number);
      const mask = a.netmask.split(".").map(Number);
      const bcast = ip.map((x, i) => (x & (mask[i] ?? 0)) | (~(mask[i] ?? 0) & 255)).join(".");
      out.push({ address: a.address, broadcast: bcast, mac: a.mac });
    }
  }
  return out;
}

/** Options for {@link sendWakeOnLan}. */
export interface SendWakeOnLanOptions {
  /** Broadcast address to send to. When omitted, every local interface's broadcast is used. */
  broadcast?: string;
  /** UDP port (default 9, the discard port that NICs listen on for WoL). */
  port?: number;
  /** An existing socket to reuse. When omitted, one is opened and closed here. */
  socket?: Socket;
}

/**
 * Sends a Wake-on-LAN magic packet to the given MAC over UDP.
 * Resolves when the send completes; rejects only on socket errors.
 *
 * @param mac - Target MAC address.
 * @param options - Optional broadcast, port and socket overrides.
 */
export async function sendWakeOnLan(mac: string, options: SendWakeOnLanOptions = {}): Promise<void> {
  const packet = buildMagicPacket(mac);
  const port = options.port ?? 9;
  const targets = options.broadcast ? [options.broadcast] : wolInterfaces().map((i) => i.broadcast);
  if (targets.length === 0) throw new Error("No broadcast interface available for Wake-on-LAN.");
  const sock = options.socket ?? createSocket({ type: "udp4", reuseAddr: true });
  const owned = !options.socket;
  try {
    if (owned) {
      await new Promise<void>((resolve, reject) => {
        sock.bind(0, () => {
          try { sock.setBroadcast(true); } catch { /* best effort */ }
          resolve();
        }).on("error", reject);
      });
    }
    await Promise.all(targets.map((b) => new Promise<void>((resolve, reject) => {
      sock.send(packet, port, b, (err) => (err ? reject(err) : resolve()));
    })));
  } finally {
    if (owned) {
      try { sock.close(); } catch { /* already closed */ }
    }
  }
}
