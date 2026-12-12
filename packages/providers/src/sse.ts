/** The most silence allowed between two stream chunks: 30 seconds. */
export const INTER_CHUNK_MS = 30_000;

/** How long a stream may wait: for its first token (TTFT), and between tokens. */
export interface StreamTimeouts {
  /** Time to the first token: milliseconds from now until the first chunk must arrive. */
  firstMs: number;
  /** The most silence allowed between two chunks (default {@link INTER_CHUNK_MS}). */
  chunkMs?: number;
  /** Called once the first chunk arrived, so the caller can stop its request-wide TTFT guard. */
  onFirstChunk?: () => void;
}

/** A stream that never started, or went silent: which deadline it broke, and of what length. */
export class StreamTimeoutError extends Error {
  /** `ttft` = the first token never arrived; `chunk` = the stream went silent between tokens. */
  readonly phase: "ttft" | "chunk";

  constructor(phase: "ttft" | "chunk", ms: number) {
    super(
      phase === "ttft"
        ? `The first token did not arrive within ${Math.round(ms / 1000)}s.`
        : `The stream went silent: no new token for ${Math.round(ms / 1000)}s.`,
    );
    this.name = "StreamTimeoutError";
    this.phase = phase;
  }
}

/** `promise`, or a {@link StreamTimeoutError} after `ms`. The pending promise is left to whoever owns it. */
function within<T>(promise: Promise<T>, ms: number, phase: "ttft" | "chunk"): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StreamTimeoutError(phase, ms)), Math.max(0, ms));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Reads a Server-Sent Events stream and yields the payload of every
 * `data:` field. Comment lines, `event:` and `id:` fields are ignored,
 * and multi-line `data:` fields are joined with `\n`, as the SSE spec says.
 *
 * With `timeouts`, the wait for the first chunk is bounded by `firstMs` (time to first token) and every later wait by
 * `chunkMs` (silence between chunks, 30 s by default); a stream that breaks one of them is closed and throws a
 * {@link StreamTimeoutError}.
 *
 * @param body - The `ReadableStream` of a `fetch` response.
 * @param timeouts - Optional TTFT and inter-chunk deadlines.
 * @returns An async iterator of `data` payloads, one per event.
 *
 * @example
 * ```ts
 * for await (const data of readSSE(res.body!, { firstMs: 60_000 })) {
 *   if (data === "[DONE]") break;
 *   console.log(JSON.parse(data));
 * }
 * ```
 */
export async function* readSSE(body: ReadableStream<Uint8Array>, timeouts?: StreamTimeouts): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];
  let first = true;
  const chunks = (body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();

  for (;;) {
    let next: IteratorResult<Uint8Array>;
    try {
      next = timeouts
        ? await within(chunks.next(), first ? timeouts.firstMs : (timeouts.chunkMs ?? INTER_CHUNK_MS), first ? "ttft" : "chunk")
        : await chunks.next();
    } catch (e) {
      // The wait was dropped: close the stream so no socket stays open on a response nobody reads any more.
      if (e instanceof StreamTimeoutError) await Promise.resolve(chunks.return?.()).catch(() => {});
      throw e;
    }
    if (next.done) break;
    if (first) {
      first = false;
      timeouts?.onFirstChunk?.();
    }
    buffer += decoder.decode(next.value, { stream: true });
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
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw Object.assign(new Error(`${init?.method ?? "GET"} ${url} → ${res.status} ${res.statusText}: ${text.slice(0, 300)}`), { status: res.status, rateHeaders: rateHeadersOf(res.headers) }) as HttpError;
  }
  return res;
}
