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
 * `fetch` that throws a readable error for non-2xx responses, including the
 * start of the response body (servers usually explain the problem there).
 * The error is an {@link HttpError}: it carries the status and the rate-limit headers.
 *
 * @param url - Request URL.
 * @param init - Standard `fetch` options.
 * @returns The response, guaranteed `ok`.
 */
export async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const res = init?.redirect ? await fetch(url, init) : await fetchFollow(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw Object.assign(new Error(`${init?.method ?? "GET"} ${url} → ${res.status} ${res.statusText}: ${text.slice(0, 300)}`), { status: res.status, rateHeaders: rateHeadersOf(res.headers) }) as HttpError;
  }
  return res;
}

/** A connection whose key the service refused (401/403): when, and the service's own words (never the key). */
export interface KeyRefusal {
  /** When (ms since epoch). */
  at: number;
  /** The HTTP status. */
  status: number;
  /** The start of the service's answer. */
  message: string;
}

const refusals = new Map<string, KeyRefusal>();

/**
 * Connections whose key was refused, by connection id. Set by the OpenAI-compatible provider on a 401/403 and cleared by
 * its next good answer or when the connection is saved again (a new provider). The task inbox reads it to stop sending
 * tasks there (instead of failing one a minute) and the settings to say why.
 */
export const keyRefusals = {
  /** @returns The refusal of this connection, or undefined. */
  get: (id: string): KeyRefusal | undefined => refusals.get(id),
  /** Marks the connection's key as refused. */
  set: (id: string, r: KeyRefusal): void => void refusals.set(id, r),
  /** Clears the mark. */
  clear: (id: string): void => void refusals.delete(id),
};

/**
 * Whether a redirect to `to` stays with the service first asked (`from`), so the key may go with it: https, and the same
 * host or a subdomain of it (ghostcli.cloud → us-server-1.ghostcli.cloud). Plain http only to the very same host and port.
 *
 * @param from - The address first asked (the connection's own).
 * @param to - Where the redirect points.
 */
export function sameService(from: URL, to: URL): boolean {
  if (to.protocol !== "https:") return to.protocol === "http:" && from.protocol === "http:" && to.host === from.host;
  const a = from.hostname.toLowerCase();
  const b = to.hostname.toLowerCase();
  if (a === b) return true;
  // The same registered domain (api.ghostcli.cloud → us-server-1.ghostcli.cloud); never across domains, never by IP.
  const site = siteOf(a);
  return !!site && site === siteOf(b);
}

/**
 * The registered domain of a host name: its last two labels, or three under a short second level of a country code
 * (`x.co.uk`, `x.com.au`). Undefined for an IP address or a one-label name.
 *
 * @param host - A lower-case host name.
 */
export function siteOf(host: string): string | undefined {
  if (/^[\d.]+$/.test(host) || host.includes(":")) return undefined;
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return undefined;
  const n = parts.length >= 3 && parts[parts.length - 1]!.length === 2 && /^(co|com|net|org|ac|gov|edu)$/.test(parts[parts.length - 2]!) ? 3 : 2;
  return parts.slice(-n).join(".");
}

/**
 * `fetch` that follows redirects itself (at most 5), because `fetch` drops `Authorization` on a redirect to another host
 * (GhostCLI's 307 to `us-server-*.ghostcli.cloud`, 15.12, answered 401 "Missing Authorization"). A 307/308 within the
 * same service ({@link sameService}) is sent again with the same method, headers and body; to any other host the
 * `authorization` and `x-api-key` headers are left out, so the key never reaches a stranger. 301/302/303 become a GET
 * without body, as browsers do.
 *
 * @param url - Request URL.
 * @param init - Standard `fetch` options (`redirect` is set here).
 * @returns The last answer.
 */
export async function fetchFollow(url: string, init?: RequestInit): Promise<Response> {
  const first = new URL(url);
  let at = first;
  let req: RequestInit = { ...init, redirect: "manual" };
  for (let hop = 0; ; hop++) {
    const res = await fetch(at, req);
    const location = res.headers.get("location");
    if (res.status < 300 || res.status > 399 || res.status === 304 || !location || hop >= 5) return res;
    await res.body?.cancel().catch(() => undefined);
    const next = new URL(location, at);
    const headers = new Headers(req.headers);
    // The key goes on to the very same origin, or with a 307/308 (the same request again) to another host of the same
    // registered domain; never to another domain.
    const resend = res.status === 307 || res.status === 308;
    if (!(next.origin === at.origin || (resend && sameService(first, next)))) {
      headers.delete("authorization");
      headers.delete("x-api-key");
    }
    const keep = res.status === 307 || res.status === 308 || (req.method ?? "GET").toUpperCase() === "GET" || (req.method ?? "").toUpperCase() === "HEAD";
    if (!keep) {
      headers.delete("content-type");
      req = { ...req, method: "GET", body: undefined, headers };
    } else req = { ...req, headers };
    at = next;
  }
}
