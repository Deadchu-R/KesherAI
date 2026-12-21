/**
 * The TypeScript side of the kesherd port (docs/KESHERD_PORT_PLAN.md, step 4): the feature flag and the client that
 * streams a chat through the Rust daemon (`POST /v1/chat`, SSE with the same event shapes as `ChatStreamEvent`), with
 * a fall back to the TypeScript provider when kesherd is off or not reachable. The daemon itself is not in the repo yet.
 */
import type { ChatStreamEvent } from "@kesher/shared";
import type { ProviderChatRequest } from "./provider.js";
import { readSSE } from "./sse.js";

/** The setting that turns kesherd on (default off). */
export const KESHERD_SETTING = "kesherd.enabled";

/** Where kesherd listens and whether the owner wants it. */
export interface KesherdOptions {
  /** The saved `kesherd.enabled` setting. */
  enabled: boolean;
  /** Base URL of the daemon, e.g. `http://127.0.0.1:7421`. */
  baseUrl: string;
  /** Milliseconds to wait for `/health` before falling back. Default 1000. */
  healthTimeoutMs?: number;
  /** A test gives its own `fetch`. */
  fetch?: typeof fetch;
}

/**
 * Whether kesherd answers `GET /health` with a 2xx in time.
 *
 * @param o - The daemon's address.
 * @returns False on any error or timeout (never throws).
 */
export async function kesherdHealthy(o: KesherdOptions): Promise<boolean> {
  const f = o.fetch ?? fetch;
  try {
    const res = await f(new URL("/health", o.baseUrl), { signal: AbortSignal.timeout(o.healthTimeoutMs ?? 1000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Streams a chat through kesherd, or through `fallback` when the flag is off, the daemon is not healthy, or it fails
 * before the first event. After the first event a failure is reported as an `error` event (no second answer is started).
 *
 * @param o - The flag and the daemon's address.
 * @param req - The chat request.
 * @param fallback - The TypeScript path (a provider's `chat`).
 * @returns The chat events.
 */
export async function* kesherdChat(
  o: KesherdOptions,
  req: ProviderChatRequest,
  fallback: (req: ProviderChatRequest) => AsyncIterable<ChatStreamEvent>,
): AsyncGenerator<ChatStreamEvent> {
  if (!o.enabled || !(await kesherdHealthy(o))) {
    yield* fallback(req);
    return;
  }
  const f = o.fetch ?? fetch;
  let started = false;
  try {
    const res = await f(new URL("/v1/chat", o.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(req),
    });
    if (!res.ok || !res.body) throw new Error(`kesherd answered ${res.status}`);
    for await (const data of readSSE(res.body)) {
      const ev = JSON.parse(data) as ChatStreamEvent;
      started = true;
      yield ev;
      if (ev.type === "done" || ev.type === "error") return;
    }
    if (!started) throw new Error("kesherd sent no events");
  } catch (e) {
    if (!started) {
      yield* fallback(req);
      return;
    }
    yield { type: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
