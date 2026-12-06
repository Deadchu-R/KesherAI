/**
 * Where a request comes from: this computer (not through a tunnel) or a paired device.
 * Kept apart from auth.ts so routes can ask without pulling in the auth hook.
 */
import { hostname, networkInterfaces } from "node:os";
import type { FastifyRequest } from "fastify";

/**
 * Whether a request comes from this computer.
 *
 * @param ip - `request.ip`.
 * @returns `true` for IPv4/IPv6 loopback addresses.
 */
export function isLoopback(ip: string): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

/** Headers a tunnel or proxy adds. A request carrying one came from outside, even if it reached us over 127.0.0.1. */
const FORWARDED = ["cf-connecting-ip", "cf-ray", "x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-proto", "tailscale-user-login", "tailscale-headers-info", "tailscale-funnel-request"];

/**
 * Whether a request really comes from this computer: from a loopback
 * address and not forwarded by a tunnel (Cloudflare connects over
 * 127.0.0.1, so the address alone is not enough).
 *
 * @param request - The request.
 * @returns `true` only for requests made on this computer.
 */
export function isLocalRequest(request: Pick<FastifyRequest, "ip" | "headers">): boolean {
  return isLoopback(request.ip) && !FORWARDED.some((h) => request.headers[h] !== undefined) && localHost(request.headers.host);
}

/**
 * Whether the address the browser used is this computer's own name. A page
 * on another site can make its name point at 127.0.0.1 (DNS rebinding); its
 * requests then come from this computer but carry that site's name, so they
 * are not trusted as local.
 *
 * @param host - The Host header.
 * @returns Whether it names this computer.
 */
export function localHost(host: string | undefined): boolean {
  if (host === undefined) return true;
  const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name.endsWith(".localhost") || name === "127.0.0.1" || name === "::1" || name === hostname().toLowerCase() || name === `${hostname().toLowerCase()}.local`;
}

/** The Trusted Host allowlist's fixed names: this computer's own loopback addresses. */
const TRUSTED_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "::"]);

/** Name endings KesherAI is published under from outside: Cloudflare's quick tunnels and Tailscale's names. */
const TRUSTED_HOST_ENDINGS = [".trycloudflare.com", ".ts.net"];

/**
 * Whether an address belongs to the local networks: loopback, private IPv4 (10/8, 172.16/12,
 * 192.168/16), link-local (169.254/16), Tailscale's CGNAT range (100.64/10) and IPv6 local
 * addresses (fc00::/7 unique local, fe80::/10 link-local). An IPv4-mapped IPv6 address is
 * read as its IPv4 form.
 *
 * @param ip - A client address, or a Host header that may be an IP literal.
 * @returns Whether the address is on a local network.
 */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  if (isLoopback(v)) return true;
  if (v.includes(":")) return /^[fc]/.test(v) || /^fe[89ab]/.test(v);
  const parts = v.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/** This computer's own addresses (LAN, Tailscale, public), refreshed at most every 30 seconds. */
let ownCache: { at: number; addresses: Set<string> } | undefined;

/**
 * The addresses of this computer's network interfaces — its LAN, Tailscale and public ones —
 * cached for 30 seconds so the check costs nothing per request.
 *
 * @returns The interface addresses, lower-cased.
 */
function ownAddresses(): Set<string> {
  const at = Date.now();
  if (ownCache && at - ownCache.at < 30_000) return ownCache.addresses;
  const addresses = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) if (entry.address) addresses.add(entry.address.toLowerCase());
  }
  ownCache = { at, addresses };
  return addresses;
}

/**
 * The Host header as a bare name: the port and the brackets of an IPv6 literal taken off.
 *
 * @param host - The Host header.
 * @returns The name it addresses, or undefined when there is no Host header.
 */
function hostName(host: string | undefined): string | undefined {
  if (typeof host !== "string") return undefined;
  const name = host.trim().toLowerCase();
  if (name.startsWith("[")) {
    const end = name.indexOf("]");
    return end > 0 ? name.slice(1, end) : name;
  }
  const colon = name.lastIndexOf(":");
  return colon > 0 && /^\d+$/.test(name.slice(colon + 1)) ? name.slice(0, colon) : name;
}

/**
 * Whether a Host header is on the Trusted Host allowlist: this computer's own names
 * (localhost, its hostname, hostname.local), the local networks' addresses (its own LAN
 * address among them) and the tunnel addresses it is published under.
 *
 * @param host - The Host header (a name or an IP literal, with a port).
 * @returns Whether the request is addressed to this computer.
 */
export function trustedHost(host: string | undefined): boolean {
  const name = hostName(host);
  if (name === undefined || name === "") return true;
  if (TRUSTED_HOSTS.has(name) || name.endsWith(".localhost")) return true;
  if (TRUSTED_HOST_ENDINGS.some((ending) => name.endsWith(ending))) return true;
  const mine = hostname().toLowerCase();
  if (name === mine || name === `${mine}.local`) return true;
  if (isPrivateAddress(name)) return true;
  return ownAddresses().has(name);
}

/**
 * Whether a request may reach the API: the Trusted Host / LAN origin allowlist.
 *
 * A request from this computer or from the LAN must be addressed to this computer (a Host
 * from the allowlist). A page on another site whose name was pointed here (DNS rebinding) and
 * a device probing the API under a foreign name are refused with 403 before they reach any
 * route — with or without a key. The internet link keeps its own checks: a request a tunnel
 * vouches for (Cloudflare or Tailscale Funnel, arriving over 127.0.0.1) or one from a public
 * address is not judged by its Host here; the token decides there.
 *
 * @param request - The request (its address and headers).
 * @returns Whether the request may go on to the routes.
 */
export function trustedOrigin(request: Pick<FastifyRequest, "ip" | "headers">): boolean {
  const viaTunnel = isLoopback(request.ip) && (request.headers["cf-connecting-ip"] !== undefined || request.headers["tailscale-funnel-request"] !== undefined);
  if (viaTunnel) return true;
  if (!isLoopback(request.ip) && !isPrivateAddress(request.ip)) return true;
  return trustedHost(request.headers.host);
}

/** The paired device a request came in with (its own key), if any. */
const pairedDevice = new WeakMap<object, string>();

/** @returns The name of the paired device that sent this request (with its own key), or undefined. */
export function pairedDeviceOf(request: Pick<FastifyRequest, "raw">): string | undefined {
  return pairedDevice.get(request.raw);
}

const pairedDeviceId = new WeakMap<object, string>();

/** @returns The id of the paired device that sent this request (with its own key), or undefined. */
export function pairedDeviceIdOf(request: Pick<FastifyRequest, "raw">): string | undefined {
  return pairedDeviceId.get(request.raw);
}

/**
 * Remembers which paired device sent a request (called by the auth check once its key matched).
 *
 * @param raw - The request's raw Node request.
 * @param name - The device's name.
 * @param id - The device's id, when it has one.
 */
export function markPairedDevice(raw: object, name: string, id?: string): void {
  pairedDevice.set(raw, name);
  if (id) pairedDeviceId.set(raw, id);
}
