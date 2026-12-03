/**
 * Wake-on-LAN (CH-16, c-06 §5.4): the magic packet that wakes a sleeping
 * computer on the local network. Kept apart from devices.ts so its bytes can
 * be tested on their own.
 */
import { createSocket } from "node:dgram";

/** The UDP port network cards listen on for Wake-on-LAN packets (by convention). */
const WOL_PORT = 9;

/**
 * The bytes of a Wake-on-LAN magic packet: 6 × 0xFF, then the computer's MAC
 * address 16 times — 102 bytes in all. Six *zero* bytes would wake nothing:
 * the card's firmware looks for the 0xFF sync stream, not for zeros.
 *
 * @param mac - A MAC address: `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff` or `aabbccddeeff`.
 * @returns The packet's 102 bytes.
 * @throws When the string is not a MAC address, or is the all-zero one (it wakes nothing).
 */
export function magicPacketBytes(mac: string): Buffer {
  const hex = String(mac ?? "").trim().replace(/[-.:]/g, "");
  if (!/^[0-9a-f]{12}$/i.test(hex) || /^0{12}$/i.test(hex)) throw new Error(`Not a MAC address: ${mac}`);
  const target = Buffer.from(hex, "hex");
  const parts = [Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])];
  for (let i = 0; i < 16; i++) parts.push(target);
  return Buffer.concat(parts);
}

/**
 * Wakes a computer on this network: sends its magic packet once by UDP to
 * port 9 (the broadcast address, or the one given). The card listens for it
 * while the computer is off, so Wake-on-LAN must be enabled in its BIOS/OS.
 *
 * @param mac - The sleeping computer's MAC address (what devices.json keeps for it).
 * @param broadcastAddr - Where to send it, e.g. `192.168.1.255`; defaults to `255.255.255.255`.
 * @param port - The UDP port (9 by default; a test listens on its own port).
 * @returns Resolves once the packet has been handed to the network.
 * @throws When the MAC address is not one, or the network refuses the packet.
 */
export async function sendMagicPacket(mac: string, broadcastAddr?: string, port = WOL_PORT): Promise<void> {
  const packet = magicPacketBytes(mac);
  const socket = createSocket("udp4");
  try {
    // Binding first: Windows refuses setBroadcast on a socket that is not bound yet.
    await new Promise<void>((done, fail) => {
      socket.once("error", fail);
      socket.bind(() => {
        socket.setBroadcast(true);
        socket.send(packet, 0, packet.length, port, broadcastAddr ?? "255.255.255.255", (err) => (err ? fail(err) : done()));
      });
    });
  } finally {
    socket.close();
  }
}
