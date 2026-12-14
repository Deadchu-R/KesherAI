/**
 * Wake-on-LAN from this computer (c-06 §5.4): the magic packet a sleeping computer listens for,
 * and where to send it on the home network. The packet is built and sent here so the wake route
 * and the hub command (CH-16) share one implementation; the "waking the PC" state lives in devices.ts.
 */
import { networkInterfaces } from "node:os";
import { createSocket } from "node:dgram";

/** The UDP port every Wake-on-LAN listener uses (the standard "discard" port, port 9). */
export const WAKE_PORT = 9;

/** The six bytes of a MAC address written `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff` or `aabb.ccdd.eeff`. */
const MAC = /^[0-9a-f]{12}$/;

/**
 * Reads a MAC address from the spellings devices publish.
 *
 * @param raw - What the device wrote (`aa:bb:cc:dd:ee:ff`, dashes, or plain hex).
 * @returns The six bytes, or `undefined` when it is not a MAC address.
 */
export function macBytes(raw: unknown): Buffer | undefined {
  if (typeof raw !== "string") return undefined;
  const hex = raw.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  return MAC.test(hex) ? Buffer.from(hex, "hex") : undefined;
}

/**
 * The magic packet for one computer: six 0xFF bytes followed by its MAC address sixteen times
 * (102 bytes in all), which a NIC with Wake-on-LAN keeps listening for while the PC sleeps.
 *
 * @param raw - The target's MAC address.
 * @returns The packet, or `undefined` when `raw` is not a MAC address.
 */
export function magicPacket(raw: unknown): Buffer | undefined {
  const mac = macBytes(raw);
  if (!mac) return undefined;
  const head = Buffer.alloc(6, 0xff);
  const body = Buffer.concat(Array.from({ length: 16 }, () => mac));
  return Buffer.concat([head, body]);
}

/**
 * The broadcast address of a network, where Wake-on-LAN packets are sent.
 *
 * @param address - IPv4 address, e.g. `192.168.1.20`.
 * @param netmask - e.g. `255.255.255.0`.
 * @returns e.g. `192.168.1.255`.
 */
export function broadcastOf(address: string, netmask: string): string {
  const a = address.split(".").map(Number);
  const m = netmask.split(".").map(Number);
  return a.map((octet, i) => (octet | (~(m[i] ?? 0) & 255)) & 255).join(".");
}

/** A home LAN address (not loopback, not a point-to-point link like Tailscale's 100.x, which has no broadcast). */
function lanAddress(address: string): boolean {
  return /^192\.168\.\d+\.\d+$/.test(address) || /^10\.\d+\.\d+\.\d+$/.test(address) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(address);
}

/**
 * The first network card of this computer on the home LAN: its MAC address and the broadcast
 * address its wake packets are sent to.
 *
 * @returns The card, or `undefined` on a computer with no LAN card (a phone).
 */
export function lanCard(): { mac: string; broadcast: string } | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.internal || !lanAddress(i.address)) continue;
      const v4 = i.family === "IPv4" || `${i.family}` === "4";
      if (v4 && i.mac && i.netmask) return { mac: i.mac.toLowerCase(), broadcast: broadcastOf(i.address, i.netmask) };
    }
  }
  return undefined;
}

/**
 * This computer's MAC address (`aa:bb:cc:dd:ee:ff`, lower case): what it publishes in its device
 * entry so another computer on the LAN can wake it.
 *
 * @returns The address, or `undefined` when this computer has no LAN card.
 */
export function ownMac(): string | undefined {
  return lanCard()?.mac;
}

/**
 * Sends one magic packet on the home network so the computer with this MAC address wakes up
 * (`node:dgram` broadcast on port 9).
 *
 * @param raw - The target's MAC address, from its device entry.
 * @param address - Where to send it; defaults to this computer's LAN broadcast address, else 255.255.255.255.
 * @returns Resolves when the packet left this computer; rejects when `raw` is not a MAC address
 *   or the network refused the send.
 */
export async function sendWake(raw: unknown, address?: string): Promise<void> {
  const packet = magicPacket(raw);
  if (!packet) throw new Error("not a MAC address");
  const to = address || lanCard()?.broadcast || "255.255.255.255";
  const socket = createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.setBroadcast(true);
      socket.send(packet, WAKE_PORT, to, (err) => (err ? reject(err) : resolve()));
    });
  } finally {
    socket.close();
  }
}
