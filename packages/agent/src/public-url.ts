/**
 * Fetching only public web pages (scan 2026-11-27): the web tools (web_fetch, download_file) and research's page reads
 * open addresses that a model picks, and research may now run on a third-party model (GhostCLI). So no address on this
 * computer (KesherAI's own server on localhost), the home network, a Tailscale network (100.64.0.0/10) or a
 * link-local/unique-local IPv6 range is ever fetched: not as typed, not after a DNS lookup, and not behind a redirect.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { pinnedFetch, type Lookup } from "./pinned-fetch.js";

export type { Lookup };

/** The most redirects one fetch follows (each one is checked again). */
export const MAX_REDIRECTS = 5;

/**
 * Whether an IP address is on this computer or a private network (never fetched by a web tool).
 *
 * @param ip - An IPv4 or IPv6 address (without brackets), in any written form.
 * @returns True for loopback, unspecified, private, link-local, CGNAT/Tailscale, unique-local, multicast and reserved
 * addresses, also when an IPv4 one is mapped into IPv6.
 */
export function privateAddress(ip: string): boolean {
  const a = ip.toLowerCase().split("%")[0]!;
  if (isIP(a) === 4) return /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) || Number(a.split(".")[0]) >= 224;
  if (isIP(a) !== 6) return /^(f[cd]|fe[89ab]|ff)/.test(a);
  // One spelling for every written form (`new URL` writes a mapped IPv4 address in hex).
  const short = new URL(`http://[${a}]`).hostname.slice(1, -1);
  const mapped = hexMapped(short);
  if (mapped) return privateAddress(mapped);
  return short === "::" || short === "::1" || /^(f[cd]|fe[89ab]|ff)/.test(short);
}

/**
 * The IPv4 address inside a mapped one written in hex: `::ffff:7f00:1` → `127.0.0.1`.
 *
 * @param a - A lower-case IPv6 address.
 * @returns The IPv4 address, or undefined for any other form.
 */
export function hexMapped(a: string): string | undefined {
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (!m) return undefined;
  const hi = Number.parseInt(m[1]!, 16);
  const lo = Number.parseInt(m[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/**
 * Whether a URL's host, as written, is this computer or a private network: `localhost` (and `*.localhost`), a private
 * IP literal, or a single-label name (a home-network machine such as `router`).
 *
 * @param url - The parsed URL.
 */
export function privateHostName(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (isIP(host)) return privateAddress(host);
  return !host.includes(".");
}

const NAME_REFUSED = "Web tools only open public web pages; that name points to this computer or the home network.";

const dnsLookup: Lookup = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/**
 * Throws when a URL is not a public http(s) page: another scheme, a private host name, or a name that resolves to a
 * private address. A name that does not resolve is left to the fetch (which then fails by itself).
 *
 * @param url - The URL.
 * @param resolve - The DNS lookup.
 */
export async function assertPublicUrl(url: URL, resolve: Lookup = dnsLookup): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https links can be opened.");
  if (privateHostName(url)) throw new Error("Web tools only open public web pages, not addresses on this computer or the home network.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return;
  const ips = await resolve(host).catch(() => [] as string[]);
  if (ips.some(privateAddress)) throw new Error(NAME_REFUSED);
}

/** Sends one request without following a redirect (tests pass a fake). */
export type Send = (url: URL, init: RequestInit, resolve: Lookup) => Promise<Response>;

/** The connection looks the name up itself and goes only to a public address. */
export const sendPublic: Send = (url, init, resolve) => pinnedFetch(url, init, { resolve, refused: privateAddress, message: NAME_REFUSED });

/**
 * `fetch` for a public page: checks the address, connects only to a checked one, then follows up to
 * {@link MAX_REDIRECTS} redirects by hand, checking each new address the same way (a public page that redirects to
 * `http://127.0.0.1:…` is refused).
 *
 * @param url - The first address.
 * @param init - The fetch options (its `redirect` is not used).
 * @param resolve - The DNS lookup (tests pass a fake).
 * @param send - Sends one request (tests pass a fake).
 * @returns The final response; its `url` is empty, so the final address is returned too.
 */
export async function fetchPublic(url: URL, init: RequestInit = {}, resolve: Lookup = dnsLookup, send: Send = sendPublic): Promise<{ res: Response; url: URL }> {
  let at = url;
  // The name is looked up once for each address: the check's answer is the one the connection uses.
  const seen = new Map<string, Promise<string[]>>();
  const once: Lookup = (host) => seen.get(host) ?? seen.set(host, resolve(host)).get(host)!;
  for (let hop = 0; ; hop++) {
    seen.clear();
    await assertPublicUrl(at, once);
    const res = await send(at, init, once);
    const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!to) return { res, url: at };
    // Not read: the redirect's own body is dropped.
    await res.body?.cancel().catch(() => undefined);
    if (hop >= MAX_REDIRECTS) throw new Error("The page redirected too many times.");
    at = new URL(to, at);
  }
}
