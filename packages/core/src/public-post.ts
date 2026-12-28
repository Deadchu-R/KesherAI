import { guardedLookup, privateAddress } from "@kesher/agent";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/**
 * POSTs to a public server only (the phone's push address): the name is looked up when the message is sent, the
 * connection goes only to the addresses that were checked, and a redirect is handed back, never followed.
 */

const NOT_PUBLIC = "The push server is not on the public internet.";

export { privateAddress };

/** Looks a name up (tests pass a fake). */
export type Resolve = (host: string) => Promise<string[]>;

/** Every address a name has, from the system's resolver. */
export const dnsResolve: Resolve = async (host) => (await lookup(host, { all: true })).map((r) => r.address);

/**
 * A `lookup` for a socket that answers only with public addresses: one private address refuses the name.
 *
 * @param resolve - Looks a name up.
 */
export function publicLookup(resolve: Resolve): LookupFunction {
  return guardedLookup({ resolve, refused: privateAddress, message: NOT_PUBLIC });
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
