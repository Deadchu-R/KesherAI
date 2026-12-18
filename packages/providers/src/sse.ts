/**
 * Reads a Server-Sent Events stream and yields the payload of every
 * `data:` field. Comment lines, `event:` and `id:` fields are ignored,
 * and multi-line `data:` fields are joined with `\n`, as the SSE spec says.
 *
 * @param body - The `ReadableStream` of a `fetch` response.
 * @returns An async iterator of `data` payloads, one per event.
 *
 * @example
 * ```ts
 * for await (const data of readSSE(res.body!)) {
 *   if (data === "[DONE]") break;
 *   console.log(JSON.parse(data));
 * }
 * ```
 */
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];

  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line === "") {
        if (dataLines.length > 0) yield dataLines.join("\n");
        dataLines = [];
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
  }
  if (dataLines.length > 0) yield dataLines.join("\n");
}

/** An error from a non-2xx answer: the status and the rate-limit headers the server sent (never the request's own headers). */
export interface HttpError extends Error {
  /** The HTTP status. */
  status: number;
  /** `retry-after` and the `x-ratelimit-*` / `ratelimit-*` headers of the answer, lower-cased. */
  rateHeaders: Record<string, string>;
}

/**
 * The headers of an answer that say how long to wait or how much is left (`retry-after`, `x-ratelimit-*`, `ratelimit-*`).
 *
 * @param headers - The answer's headers.
 * @returns Those headers, lower-cased.
 */
export function rateHeadersOf(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    const key = k.toLowerCase();
    if (key === "retry-after" || key.startsWith("x-ratelimit-") || key.startsWith("ratelimit-")) out[key] = v.slice(0, 80);
  });
  return out;
}

/**
 * Whether a redirect may carry the connection's headers (its key) to `to`: https only, to the base URL's own host or one
 * of its subdomains (18.12: ghostcli.cloud → us-server-1.ghostcli.cloud). Anything else is a foreign host.
 *
 * @param base - The connection's base URL.
 * @param to - Where the redirect points.
 */
export function keyMayFollow(base: string, to: URL): boolean {
  let host: string;
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    return false;
  }
  const h = to.hostname.toLowerCase();
  return to.protocol === "https:" && !!host && (h === host || h.endsWith(`.${host}`));
}

/** Redirects that keep the method and the body (RFC 9110 §15.4.8–9), and the most followed for one request. */
const KEEP_BODY_REDIRECTS = new Set([307, 308]);
const MAX_REDIRECTS = 5;

/**
 * `fetch` with `redirect: "manual"` that follows a 307/308 (and a 301/302/303 for a GET) itself, sending the same headers
 * and body again, but only to the connection's own site ({@link keyMayFollow}). Node's `fetch` drops `Authorization`
 * when a redirect changes host, so a relay that moved its API to a regional server answered 401 "Missing Authorization".
 * A redirect elsewhere throws: the key is never sent to a foreign host. The key never appears in the error.
 *
 * @param url - Request URL.
 * @param init - Standard `fetch` options (its `redirect` is ignored).
 * @param base - The connection's base URL.
 * @returns The final, non-redirect response (any status).
 */
export async function fetchKeyed(url: string, init: RequestInit, base: string): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  let at = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(at, { ...init, redirect: "manual" });
    const loc = res.headers.get("location");
    const follows = KEEP_BODY_REDIRECTS.has(res.status) || (method === "GET" && (res.status === 301 || res.status === 302 || res.status === 303));
    if (!follows || !loc) return res;
    await res.body?.cancel().catch(() => undefined);
    let to: URL;
    try {
      to = new URL(loc, at);
    } catch {
      throw Object.assign(new Error(`${method} ${at} → ${res.status}: the redirect's address is not valid.`), { status: res.status, rateHeaders: {} }) as HttpError;
    }
    if (!keyMayFollow(base, to)) throw Object.assign(new Error(`${method} ${at} → ${res.status}: redirected to ${to.protocol}//${to.host}, outside this connection's site; not followed, so the key was not sent there.`), { status: res.status, rateHeaders: {} }) as HttpError;
    if (hop + 1 >= MAX_REDIRECTS) throw Object.assign(new Error(`${method} ${url}: more than ${MAX_REDIRECTS} redirects.`), { status: res.status, rateHeaders: {} }) as HttpError;
    at = to.href;
  }
}

/**
 * `fetch` that throws a readable error for non-2xx responses, including the
 * start of the response body (servers usually explain the problem there).
 * The error is an {@link HttpError}: it carries the status and the rate-limit headers.
 *
 * @param url - Request URL.
 * @param init - Standard `fetch` options.
 * @param keySite - The connection's base URL: redirects are followed by {@link fetchKeyed} (the headers go only to
 *   that site), not by `fetch` itself (which drops `Authorization` on a move to another host).
 * @returns The response, guaranteed `ok`.
 */
export async function fetchOk(url: string, init?: RequestInit, keySite?: string): Promise<Response> {
  const res = keySite ? await fetchKeyed(url, init ?? {}, keySite) : await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw Object.assign(new Error(`${init?.method ?? "GET"} ${url} → ${res.status} ${res.statusText}: ${text.slice(0, 300)}`), { status: res.status, rateHeaders: rateHeadersOf(res.headers) }) as HttpError;
  }
  return res;
}
