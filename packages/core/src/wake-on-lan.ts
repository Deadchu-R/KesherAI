import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

/** A hardware address and the LAN address it was last seen on. */
export interface WakeAdapter {
  address: string;
  mac: string;
}

const privateAddress = (ip: string) => isIPv4(ip) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
const adapterMac = (mac: string) => /^(?:[\da-f][02468ace])(?::[\da-f]{2}){5}$/i.test(mac) && mac !== "00:00:00:00:00:00";
const localAdapters = () => Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter(
  (a) => a.family === "IPv4" && !a.internal && privateAddress(a.address) && adapterMac(a.mac),
));

/** Collects the local LAN interfaces that can receive a Wake-on-LAN packet. */
export function wakeAdapters(): WakeAdapter[] {
  return localAdapters().map(({ address, mac }) => ({ address, mac }));
}

/**
 * Matches advertised adapters against the sender's currently attached LANs.
 * @param adapters - The target computer's last published LAN adapters.
 * @param local - The sender's current interfaces.
 */
export function wakeDestinations(
  adapters: WakeAdapter[] | undefined,
  local: ReadonlyArray<{ address: string; netmask: string }> = localAdapters(),
): Array<{ mac: string; source: string; broadcast: string }> {
  if (!Array.isArray(adapters)) return [];
  return local.flatMap(({ address: source, netmask }) => {
    if (!privateAddress(source) || !isIPv4(netmask)) return [];
    const ip = source.split(".").map(Number);
    const mask = netmask.split(".").map(Number);
    const subnet = ip.map((octet, i) => octet & mask[i]!);
    const broadcast = ip.map((octet, i) => octet | (255 ^ mask[i]!)).join(".");
    if (broadcast === source || mask.every((octet) => octet === 0) || !privateAddress(broadcast)) return [];
    return adapters.flatMap((a) => {
      if (typeof a?.address !== "string" || !privateAddress(a.address) || typeof a.mac !== "string" || !adapterMac(a.mac)) return [];
      if ([source, broadcast, subnet.join(".")].includes(a.address)) return [];
      return a.address.split(".").every((octet, i) => (Number(octet) & mask[i]!) === subnet[i])
        ? [{ mac: a.mac, source, broadcast }]
        : [];
    });
  });
}

/**
 * Builds a Wake-on-LAN magic packet for a network adapter.
 * @param mac - The adapter's colon-separated hardware address.
 */
export function magicPacket(mac: string): Buffer {
  if (!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac)) throw new Error("Invalid MAC address");
  const address = Buffer.from(mac.replaceAll(":", ""), "hex");
  const packet = Buffer.alloc(102, 0xff);
  for (let offset = 6; offset < packet.length; offset += address.length) address.copy(packet, offset);
  return packet;
}

/**
 * Broadcasts a magic packet on UDP port 9 from the matching local interface.
 * @param mac - The hardware address of the sleeping adapter.
 * @param source - The sender's local IPv4 address.
 * @param broadcast - The broadcast address calculated from that interface's netmask.
 */
export async function sendWakePacket(mac: string, source: string, broadcast: string): Promise<void> {
  const packet = magicPacket(mac);
  const socket = createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, source, () => {
        try {
          socket.setBroadcast(true);
          socket.send(packet, 9, broadcast, (error) => error ? reject(error) : resolve());
        } catch (error) {
          reject(error);
        }
      });
    });
  } finally {
    socket.close();
  }
}
