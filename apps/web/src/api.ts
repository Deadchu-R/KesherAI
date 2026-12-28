/**
 * Thin client for the core server's HTTP API (docs/API.md).
 *
 * On this computer no token is needed. A phone opens the UI once with
 * `?token=…` (shown on the desktop's Connections screen); the token is kept
 * in localStorage and sent with every request.
 */
import { getCache } from "./api-cache";
import { DEP_MISSING_CODE, reportMissingDep } from "./dep-missing";
import { inboxDeltas, isDeltaPath } from "./inbox-delta";
import { netFailure, netFailureText, shouldRetry } from "./net-errors";
import { PROBE_MS, reportReach, reportTimeout, setHealthProbe, watchRead } from "./server-busy";
import { isAndroidAppOrigin, type ChatMessage, type ChatStreamEvent, type ModelInfo, type Asset } from "@kesher/shared";
import { startHold } from "./start-gate";

const TOKEN_KEY = "kesher-token";

/** Where the Android app's own connect screen lives, when this page was opened from the app. */
const APP_HOME_KEY = "kesher-app-home";

/** MAC address of the paired computer, for Wake-on-LAN. */
const WAKE_MAC_KEY = "kesher-wake-mac";

/** Broadcast address of the paired computer's network, for Wake-on-LAN. */
const WAKE_BCAST_KEY = "kesher-wake-bcast";

/** @returns The Android app's connect screen, if this page runs inside the app. */
export function appHome(): string | null {
  try {
    return localStorage.getItem(APP_HOME_KEY);
  } catch {
    return null;
  }
}

/** Whether this page was opened from another device (a phone) with a pairing token. */
export function isRemote(): boolean {
  try {
    return !!localStorage.getItem(TOKEN_KEY);
  } catch {
    return false;
  }
}

/**
 * Leaves this computer: forgets its token here, and in the Android app also
 * removes it from the app's list of computers (by address, never the token).
 */
export function disconnectComputer(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
  const home = appHome();
  location.href = home ? `${home.replace(/\/$/, "")}/?switch=1&forget=${encodeURIComponent(location.origin)}` : location.pathname;
}

(() => {
  // Outside a browser (the tests import pages that import this), there is no address to read.
  if (typeof location === "undefined") return;
  const params = new URLSearchParams(location.search);
  // The Android app opens this page with ?app=<its own address>, so the menu can offer "Switch computer".
  const app = params.get("app");
  if (isAndroidAppOrigin(app)) {
    try {
      localStorage.setItem(APP_HOME_KEY, app);
    } catch {
      // ignore
    }
  }
  const fromUrl = params.get("token");
  if (fromUrl) {
    try {
      localStorage.setItem(TOKEN_KEY, fromUrl);
    } catch {
      // ignore
    }
  }
  // Save Wake-on-LAN parameters from the URL (set by PhoneSection when pairing).
  const wakeMac = params.get("wake");
  const wakeBcast = params.get("bcast");
  if (wakeMac) {
    try {
      localStorage.setItem(WAKE_MAC_KEY, wakeMac);
    } catch {
      // ignore
    }
  }
  if (wakeBcast) {
    try {
      localStorage.setItem(WAKE_BCAST_KEY, wakeBcast);
    } catch {
      // ignore
    }
  }
  if (fromUrl || app) {
    history.replaceState(null, "", location.pathname + location.hash);
  }
})();

/** @returns The stored MAC address for Wake-on-LAN, or `null`. */
export function getWakeMac(): string | null {
  try {
    return localStorage.getItem(WAKE_MAC_KEY);
  } catch {
    return null;
  }
}

/** @returns The stored broadcast address for Wake-on-LAN, or `null`. */
export function getWakeBcast(): string | null {
  try {
    return localStorage.getItem(WAKE_BCAST_KEY);
  } catch {
    return null;
  }
}

/** @returns This device's own key (kd_…) when it has one, for the phone app's native parts. */
export function deviceKey(): string | undefined {
  const t = token();
  return t?.startsWith("kd_") ? t : undefined;
}

function token(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * Adds the remote token to a URL, for `<img src>` and `EventSource`, which
 * cannot send headers.
 *
 * @param url - Relative URL.
 * @returns The URL with `token=` when one is stored.
 */
export function withToken(url: string): string {
  const tk = token();
  return tk ? `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(tk)}` : url;
}

/** How long a plain read (GET) waits for the computer before it gives up. */
export const GET_TIMEOUT_MS = 30_000;

/**
 * Calls the API and parses JSON. Throws with the server's error message.
 *
 * @param path - e.g. `/api/models`.
 * @param init - fetch options; a plain object `body` is sent as JSON.
 * @returns Parsed JSON.
 */
export async function api<T>(path: string, init: Omit<RequestInit, "body"> & { body?: unknown } = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  // A change drops every saved reading; a plain GET shares requests and slow data (api-cache.ts).
  if (method !== "GET") getCache.clear();
  else if (init.body === undefined && !init.signal && init.cache !== "no-store") {
    // While the first screen is being built, reads it does not show wait a moment (start-gate.ts).
    const hold = startHold(path);
    if (hold) await hold;
    // The task list asks only for what changed since its last reading (inbox-delta.ts).
    return getCache.get(path, () => (isDeltaPath(path) ? inboxDeltas.get<T>(path, (p) => send<unknown>(p, init)) : send<T>(path, init)));
  }
  return send<T>(path, init);
}

// The busy strip's cheap question (server-busy.ts): a bare fetch, so its own wait or failure reports nothing.
setHealthProbe(async () => {
  const tk = token();
  const res = await fetch("/api/health", { ...(tk ? { headers: { authorization: `Bearer ${tk}` } } : {}), cache: "no-store", ...(typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(PROBE_MS) } : {}) });
  return res.ok;
});

/** The request itself: the token, the JSON body, the parsed answer or the server's error. */
async function send<T>(path: string, init: Omit<RequestInit, "body"> & { body?: unknown }): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  const tk = token();
  if (tk) headers.authorization = `Bearer ${tk}`;
  let body: BodyInit | undefined;
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.body);
  }
  // A read that gets no answer (a computer that is very busy) fails after a while instead of leaving the page empty
  // for ever; writes and calls with their own signal are left alone (a long install must not be cut).
  const method = (init.method ?? "GET").toUpperCase();
  const timed = () => (method === "GET" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(GET_TIMEOUT_MS) : undefined);
  let res: Response;
  // A read that waits more than a few seconds tells the page the computer is busy (server-busy.ts watchRead).
  const readDone = method === "GET" && !init.signal ? watchRead() : undefined;
  try {
    res = await fetchOnce(path, { ...init, headers, body }, init.signal, timed, method);
    reportReach(undefined);
  } catch (e) {
    // The page's "busy / reconnecting" strip (server-busy.ts, ServerBusy.tsx) shows while the server does not answer.
    const kind = netFailure(e);
    // A read that timed out while /api/health still answers is a slow part, not a busy computer.
    if (kind === "timeout" && path !== "/api/health") void reportTimeout();
    else reportReach(kind);
    // The browser's raw text ("signal timed out", "Failed to fetch") becomes a friendly one (net-errors.ts); a stop
    // the caller asked for keeps its AbortError so the caller can ignore it.
    rethrowFriendly(e);
  } finally {
    readDone?.();
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string; category?: string };
  if (!res.ok && res.status === 424 && json.code === DEP_MISSING_CODE) reportMissingDep((json as { installId?: unknown }).installId);
  if (!res.ok) throw new ApiError(json.error ?? `${res.status} ${res.statusText}`, res.status, json.code, json.category, json as Record<string, unknown>);
  return json;
}

/** The wait before the one automatic retry of a read that timed out or found no network (ms). */
export const RETRY_DELAY_MS = 1_500;

/**
 * One fetch, and for a plain read that timed out or found no network one more try after a short wait (a write is
 * never sent twice: it may have happened already). A read with its own signal is retried only if that signal is
 * not stopped.
 */
async function fetchOnce(path: string, init: RequestInit, own: AbortSignal | null | undefined, timed: () => AbortSignal | undefined, method: string): Promise<Response> {
  const go = () => {
    const signal = own ?? timed();
    return fetch(path, { ...init, ...(signal ? { signal } : {}) });
  };
  try {
    return await go();
  } catch (e) {
    // A caller's own timeout signal stays fired, so only reads without one (or with a live one) are tried again.
    if (!shouldRetry(netFailure(e), method) || own?.aborted) throw e;
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return go();
  }
}

/**
 * Throws a network failure of a stream as a friendly {@link ApiError} (a stop the caller asked for stays an AbortError).
 *
 * @param e - What `fetch` threw.
 */
function rethrowFriendly(e: unknown): never {
  const kind = netFailure(e);
  if (!kind || kind === "aborted") throw e;
  throw new ApiError(netFailureText(kind, isRemote()), 0, kind);
}

/** An error from the server, with its machine-readable `code` when it sent one (e.g. `no-model`). */
export class ApiError extends Error {
  /**
   * @param message - Human-readable message.
   * @param status - HTTP status.
   * @param code - e.g. `no-model`.
   * @param category - For `no-model`: which category needs a model.
   * @param body - The whole answer (e.g. `unsupported` for an engine version a plugin does not support).
   */
  constructor(message: string, readonly status: number, readonly code?: string, readonly category?: string, readonly body?: Record<string, unknown>) {
    super(message);
  }
}

/**
 * Streams a chat reply.
 *
 * @param modelId - Global model id.
 * @param messages - Conversation so far.
 * @param onEvent - Called for every streamed event.
 * @param signal - Abort to stop generation.
 */
export async function streamChat(
  modelId: string,
  messages: ChatMessage[],
  onEvent: (e: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const tk = token();
  if (tk) headers.authorization = `Bearer ${tk}`;
  const res = await fetch("/api/chat", { method: "POST", headers, body: JSON.stringify({ modelId, messages }), signal }).catch(rethrowFriendly);
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      if (data) onEvent(JSON.parse(data) as ChatStreamEvent);
    }
  }
}

/**
 * Posts JSON and reads the answer as Server-Sent Events (`data:` lines of JSON), calling `onEvent` for each.
 *
 * @param path - e.g. `/api/span-edit`.
 * @param body - Sent as JSON.
 * @param onEvent - Called for every event.
 * @param signal - Abort to stop (the server stops the model too).
 */
export async function streamPost<T>(path: string, body: unknown, onEvent: (e: T) => void, signal?: AbortSignal): Promise<void> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const tk = token();
  if (tk) headers.authorization = `Bearer ${tk}`;
  const res = await fetch(path, { method: "POST", headers, body: JSON.stringify(body), signal }).catch(rethrowFriendly);
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      if (data) onEvent(JSON.parse(data) as T);
    }
  }
}

/** Result of `GET /api/models`. */
export interface ModelListing {
  models: ModelInfo[];
  errors: Array<{ providerId: string; message: string }>;
}

export type { ModelInfo, Asset, ChatMessage };
