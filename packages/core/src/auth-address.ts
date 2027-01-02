/**
 * Which addresses a connector's sign-in may use. A server elsewhere must not send KesherAI (or the person's browser) to
 * something on this computer or the home network; a server that is itself there may.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** The addresses a name stands for (none when it has none). */
export type Lookup = (host: string) => Promise<string[]>;

/** The computer's own name resolution. */
export const systemLookup: Lookup = (host) => dnsLookup(host, { all: true }).then((list) => list.map((a) => a.address), () => []);

/** This computer, private networks, link-local and the carrier range Tailscale uses. IPv4-mapped IPv6 counts too. */
const LOCAL = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) LOCAL.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10]] as const) LOCAL.addSubnet(net, bits, "ipv6");

/** A host's addresses: the literal itself, or what its name resolves to. Undefined for a name only a local network has. */
async function addressesOf(url: URL, lookup: Lookup): Promise<string[] | undefined> {
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIP(host)) return [host];
  // A name without a dot, or one of the home-network endings, never belongs to the internet.
  if (!host.includes(".") || /\.(localhost|local|internal|home\.arpa)$/.test(host)) return undefined;
  return lookup(host);
}

const isLocal = (ip: string) => LOCAL.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

/**
 * Whether an https address is on this computer or the home network (a name only a local network has counts).
 *
 * @param url - The address.
 * @param lookup - How names become addresses.
 */
export async function isHomeHttps(url: string, lookup: Lookup = systemLookup): Promise<boolean> {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const addresses = await addressesOf(u, lookup);
    return addresses === undefined || addresses.some(isLocal);
  } catch {
    return false;
  }
}

/**
 * The rule for one MCP server: its own origin is always fine. Another address must be https and public, unless the
 * server itself is on this computer or the home network.
 *
 * @param serverUrl - The MCP server's address, as the person set it up.
 * @param lookup - How names become addresses.
 * @returns Whether an address the server handed over may be used (the caller still checks https).
 */
export function reachRule(serverUrl: string, lookup: Lookup = systemLookup): (url: string) => Promise<boolean> {
  let serverLocal: Promise<boolean> | undefined;
  return async (url) => {
    const server = new URL(serverUrl);
    const u = new URL(url);
    if (u.origin === server.origin) return true;
    serverLocal ??= addressesOf(server, lookup).then((a) => a === undefined || (a.length > 0 && a.every(isLocal)));
    if (await serverLocal) return true;
    if (u.protocol !== "https:") return false;
    const addresses = await addressesOf(u, lookup);
    // A name that does not resolve reaches nothing, so it is left to the request to fail.
    return addresses !== undefined && !addresses.some(isLocal);
  };
}
