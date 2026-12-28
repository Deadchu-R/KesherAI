import { hexMapped, privateAddress as privateWebAddress } from "@kesher/agent";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/**
 * POSTs to a public server only (the phone's push address): the name is looked up when the message is sent, the
 * connection goes only to the addresses that were checked, and a redirect is handed back, never followed.
 */

const NOT_PUBLIC = "The push server is not on the public internet.";

/** Looks a name up (tests pass a fake). */
export type Resolve = (host: string) => Promise<string[]>;

/** Every address a name has, from the system's resolver. */
export const dnsResolve: Resolve = async (host) => (await lookup(host, { all: true })).map((r) => r.address);

/**
 * Whether an address is on this computer, the home network, Tailscale or another private range.
 *
 * @param ip - An IPv4 or IPv6 address, in any written form.
 * @returns True for loopback, private, link-local, CGNAT, unique-local, unspecified, multicast and reserved
 * addresses, also when an IPv4 one is mapped into IPv6.
 */
export function privateAddress(ip: string): boolean {
  const a = ip.toLowerCase().split("%")[0]!;
  if (isIP(a) === 4) return privateWebAddress(a) || Number(a.split(".")[0]) >= 224;
  if (isIP(a) !== 6) return /^(f[cd]|fe[89ab]|ff)/.test(a);
  // One spelling for every written form (`new URL` writes a mapped IPv4 address in hex).
  const short = new URL(`http://[${a}]`).hostname.slice(1, -1);
  const v4 = hexMapped(short);
  return v4 ? privateAddress(v4) : short.startsWith("ff") || privateWebAddress(short);
}

/**
 * A `lookup` for a socket that answers only with public addresses: one private address refuses the name.
 *
 * @param resolve - Looks a name up.
 */
export function publicLookup(resolve: Resolve): LookupFunction {
  return (host, options, callback) => {
    resolve(host).then(
      (ips) => {
        const found = ips.map((address) => ({ address, family: isIP(address) }));
        const first = found[0];
        if (!first || ips.some(privateAddress)) callback(new Error(NOT_PUBLIC), "");
        else if (options.all) callback(null, found);
        else callback(null, first.address, first.family);
      },
      (e: Error) => callback(e, ""),
    );
  };
}

/** What one POST sends. */
export interface PostInit {
  method: "POST";
  redirect: "manual";
  headers: Record<string, string>;
  body: Uint8Array;
  signal: AbortSignal;
}

/**
 * One POST over https to a public server.
 *
 * @param url - The address.
 * @param init - The headers, body and time limit.
 * @param resolve - Looks the name up (tests pass a fake).
 * @param send - For tests.
 * @returns The status (a redirect's own status: it is not followed).
 */
export async function postPublic(url: string, init: PostInit, resolve: Resolve = dnsResolve, send: typeof request = request): Promise<{ status: number }> {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  // An address written as numbers is never looked up, so it is checked here.
  if (u.protocol !== "https:" || (isIP(host) && privateAddress(host))) throw new Error(NOT_PUBLIC);
  return new Promise((done, fail) => {
    // Its own connection (`agent: false`): one opened earlier would skip the lookup.
    const req = send(u, { method: init.method, headers: { ...init.headers, "content-length": String(init.body.length) }, signal: init.signal, agent: false, lookup: publicLookup(resolve) }, (res) => {
      res.resume();
      done({ status: res.statusCode ?? 0 });
    });
    req.on("error", fail);
    req.end(init.body);
  });
}
