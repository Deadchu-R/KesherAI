/**
 * A `fetch` that connects only to checked addresses: the name is looked up once, by the connection itself, and the
 * socket goes to what that lookup answered. It never follows a redirect (the caller checks each one).
 */
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { pipeline, Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/** Looks a host name up (tests pass a fake). */
export type Lookup = (host: string) => Promise<string[]>;

/** Which addresses may be connected to. */
export interface Guard {
  resolve: Lookup;
  refused: (ip: string) => boolean;
  /** The error when an address is refused. */
  message: string;
}

/** A socket's `lookup` that answers only with allowed addresses: one refused address refuses the name. */
export function guardedLookup({ resolve, refused, message }: Guard): LookupFunction {
  return (host, options, callback) => {
    resolve(host).then(
      (ips) => {
        const found = ips.map((address) => ({ address, family: isIP(address) }));
        const first = found[0];
        if (!first || ips.some(refused)) callback(new Error(message), "");
        else if (options.all) callback(null, found);
        else callback(null, first.address, first.family);
      },
      (e: Error) => callback(e, ""),
    );
  };
}

function decoded(res: IncomingMessage): Readable {
  const encoding = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
  const unzip = encoding === "gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : undefined;
  // An error reaches the reader through the last stream.
  return unzip ? pipeline(res, unzip, () => undefined) : res;
}

/**
 * One request over http or https to an allowed address.
 *
 * @param url - The address.
 * @param init - Method, headers, a text or byte body and the cancel signal.
 * @param guard - Which addresses are allowed.
 * @returns The response as it came (a redirect too).
 */
export async function pinnedFetch(url: URL, init: RequestInit, guard: Guard): Promise<Response> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https links can be opened.");
  if (url.username || url.password) throw new Error("A link with a user name or password is not opened.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // An address written as numbers is never looked up, so it is checked here.
  if (isIP(host) && guard.refused(host)) throw new Error(guard.message);
  const method = (init.method ?? "GET").toUpperCase();
  const body = typeof init.body === "string" || init.body instanceof Uint8Array ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined;
  const headers: Record<string, string> = { accept: "*/*", "accept-encoding": "gzip, deflate, br" };
  new Headers(init.headers).forEach((value, name) => (headers[name] = value));
  if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((done, fail) => {
    // Its own connection (`agent: false`): one opened earlier would skip the lookup.
    const req = send(url, { method, headers, agent: false, lookup: guardedLookup(guard), ...(init.signal ? { signal: init.signal } : {}) }, (res) => {
      try {
        const status = res.statusCode ?? 0;
        const got = new Headers();
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) got.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
        const empty = method === "HEAD" || status === 204 || status === 205 || status === 304;
        if (empty) res.resume();
        done(new Response(empty ? null : (Readable.toWeb(decoded(res)) as ReadableStream<Uint8Array>), { status, statusText: res.statusMessage ?? "", headers: got }));
      } catch (err) {
        res.destroy();
        fail(err);
      }
    });
    req.on("error", fail);
    req.end(body);
  });
}
