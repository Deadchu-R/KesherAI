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

/**
 * Wraps {@link readSSE} with per-provider TTFT and inter-chunk stall guards.
 * The first payload must arrive within `ttftMs` (when set), and every subsequent
 * payload must follow within `interChunkMs` (when set). A violation throws an
 * {@link SSETimeoutError} naming which deadline was missed so callers can
 * classify the fault for the circuit breaker.
 *
 * @param body - The response body to stream.
 * @param timeouts - Provider-tuned limits; both fields are optional.
 */
export async function* readSSEWithTimeouts(
  body: ReadableStream<Uint8Array>,
  timeouts?: SSETimeouts,
): AsyncGenerator<string> {
  const inner = readSSE(body);
  if (!timeouts || (timeouts.ttftMs === undefined && timeouts.interChunkMs === undefined)) {
    yield* inner;
    return;
  }
  let first = true;
  let deadline: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reject: ((err: Error) => void) | undefined;
  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    reject = undefined;
  };
  const arm = (kind: "ttft" | "inter-chunk", ms: number) => {
    clearTimer();
    deadline = Date.now() + ms;
    new Promise<never>((_, r) => {
      reject = r;
      timer = setTimeout(() => r(new SSETimeoutError(kind, ms)), ms);
    }).catch(() => {});
  };
  try {
    if (timeouts.ttftMs !== undefined) arm("ttft", timeouts.ttftMs);
    for (;;) {
      const next = inner.next();
      const settled = await Promise.race([
                next.then((v) => ({ done: v.done, value: v.value, timedOut: false as const })),
                ...(deadline !== undefined
                  ? (() => {
                      const d = deadline;
                      return [new Promise<{ done: boolean; value: string | undefined; timedOut: true }>((resolve) => {
                        const wait = Math.max(0, d - Date.now());
                        setTimeout(() => resolve({ done: true, value: undefined, timedOut: true }), wait);
                      })];
                    })()
                  : []),
              ]);
      if (settled.timedOut) {
        // The timer already rejected; surface the timeout synchronously.
        throw new SSETimeoutError(first ? "ttft" : "inter-chunk", first ? timeouts.ttftMs! : timeouts.interChunkMs!);
      }
      if (settled.done) break;
      if (first) {
        first = false;
        if (timeouts.interChunkMs !== undefined) arm("inter-chunk", timeouts.interChunkMs);
        else clearTimer();
      } else if (timeouts.interChunkMs !== undefined) {
        arm("inter-chunk", timeouts.interChunkMs);
      }
      yield settled.value!;
    }
  } finally {
    clearTimer();
  }
}

/** An error from a non-2xx answer: the status and the rate-limit headers the server sent (never the request's own headers). */
export interface HttpError extends Error {
  /** The HTTP status. */
  status: number;
  /** `retry-after` and the `x-ratelimit-*` / `ratelimit-*` headers of the answer, lower-cased. */
  rateHeaders: Record<string, string>;
}

/**
 * Timeouts for an SSE stream, per provider. Both are optional; when omitted the
 * stream runs without that guard.
 *
 * - `ttftMs`: maximum time from calling this function until the first `data:`
 *   payload arrives. Covers slow handshakes and cold starts.
 * - `interChunkMs`: maximum gap between two consecutive `data:` payloads.
 *   Catches stalled streams where the server stopped sending mid-answer.
 */
export interface SSETimeouts {
  ttftMs?: number;
  interChunkMs?: number;
}

/** Thrown when an SSE stream violates a configured timeout. Carries which one. */
export class SSETimeoutError extends Error {
  constructor(public readonly kind: "ttft" | "inter-chunk", ms: number) {
    super(`SSE ${kind === "ttft" ? "time-to-first-token" : "inter-chunk"} timeout after ${ms} ms`);
    this.name = "SSETimeoutError";
  }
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
