/**
 * The app's side of kesherd's `SessionHost` on the wire (docs/KESHERD.md, "3.7.4 part 1: the `SessionHost`
 * interface"): open, command, next, close. Only the transport; what the app does with the items is hosted-chat.ts.
 * session-host-switch.ts decides at start whether it is used.
 */
import type { AgentEvent, AgentMessage, ApprovalDecision, Conversation, QueuedMessage } from "@kesher/shared";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { isLoopbackUrl, pickKesherd } from "./kesherd-probe.js";

/** A queued message as the host keeps it: `data` is the send's options. */
export type HostedQueued = QueuedMessage & { data?: unknown };

/** The host's queue of one chat. */
export interface HostedQueue {
  list: HostedQueued[];
  paused: boolean;
}

/** The run the host asks the app for: a message, or (`again`) the last one answered again. */
export type HostedRun = { text: string; options?: Record<string, unknown>; again?: false } | { again: true; ofUser?: unknown; text?: undefined };

/** The user's answer to a card the app waits on. */
export type HostedAnswer =
  | { requestId: string; decision: ApprovalDecision; feedback?: string; edit?: unknown }
  | { questionId: string; text: string };

/** One item of the host's ordered stream: its number and exactly one kind. */
export interface HostItem {
  n: number;
  run?: HostedRun;
  stop?: Record<string, never>;
  queue?: HostedQueue;
  answered?: HostedAnswer;
  /** Only what kesherd added itself (`regenerated`, relayed cards); kept in the chat. */
  event?: AgentEvent;
  /** A kesherd-run turn's note or assistant event, not kept: the app finishes and appends it. */
  turnEvent?: unknown;
  message?: AgentMessage;
  ask?: unknown;
  delta?: unknown;
  reply?: unknown;
  load?: unknown;
  end?: unknown;
  touched?: true;
  saved?: { updatedAt: string };
  saveFailed?: { error: string };
}

/** What opening a chat answers. */
export interface HostOpened {
  record: Conversation;
  queue: HostedQueue;
  busy: boolean;
}

/** A command's answer: the route's (or the app command's) status and body, and the items that came with it. */
export interface HostAnswer {
  status: number;
  body: unknown;
  items: HostItem[];
}

/** `not-open`: the host does not hold the chat (404). `keep`: the app keeps the chat (503). */
export type HostRefusal = "not-open" | "keep";

/** The calls of the interface. Undefined: no answer (kesherd off or not reached), so nothing is known. */
export interface SessionHostClient {
  /** Whether this kesherd serves hosted chats for this data folder. */
  ready(): Promise<boolean>;
  /** `not-open` here means there is no such chat. */
  open(chat: string): Promise<HostOpened | HostRefusal | undefined>;
  command(chat: string, command: { cmd: string } & Record<string, unknown>): Promise<HostAnswer | "not-open" | undefined>;
  /**
   * Waits up to `wait` seconds for items. `after` is the highest `n` applied: everything above it comes, again if an
   * answer that carried it was lost.
   */
  next(chat: string, wait?: number, stop?: AbortSignal, after?: number): Promise<HostItem[] | "not-open" | undefined>;
  /** Writes what is left and drops the chat; `discard` (a deleted chat) writes nothing. True: the host holds it no more. */
  close(chat: string, discard?: boolean): Promise<boolean>;
}

/** The host's default and longest wait in `next`, in seconds. */
const WAIT_SECONDS = 4;
const TIMEOUT_MS = 30_000;

/**
 * The client over HTTP. One try for each call: a command sent twice could queue a message twice.
 *
 * @param dataDir - The app's data folder.
 * @param source - Where kesherd is; undefined while the setting is off.
 * @returns The client.
 */
export function kesherdSessionHost(dataDir: string, source: () => KesherdPortOptions | undefined): SessionHostClient {
  async function ask(method: "GET" | "POST" | "DELETE", path: string, body: unknown, stop?: AbortSignal): Promise<{ status: number; json?: Record<string, unknown> } | undefined> {
    const o = source();
    if (!o?.enabled) return undefined;
    try {
      const { target } = await pickKesherd(o.target, o.link);
      if (!target.token || !isLoopbackUrl(target.url)) return undefined;
      const limit = AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_MS);
      const r = await (o.fetch ?? fetch)(`${target.url.replace(/\/+$/, "")}${path}`, {
        method,
        headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: stop ? AbortSignal.any([stop, limit]) : limit,
      });
      if (r.status === 200) return { status: 200, json: (await r.json()) as Record<string, unknown> };
      await r.body?.cancel();
      return { status: r.status };
    } catch {
      return undefined;
    }
  }
  const at = (chat: string, rest = "") => `/v1/sessions/${encodeURIComponent(chat)}${rest}`;
  const items = (v: unknown): HostItem[] => (Array.isArray(v) ? (v as HostItem[]) : []);
  return {
    async ready() {
      return (await ask("GET", "/v1/sessions", undefined))?.json?.sessions === true;
    },
    async open(chat) {
      const r = await ask("POST", at(chat), {});
      if (r?.status === 404) return "not-open";
      if (r?.status === 503) return "keep";
      return r?.json?.record ? (r.json as unknown as HostOpened) : undefined;
    },
    async command(chat, command) {
      const r = await ask("POST", at(chat, "/command"), command);
      if (r?.status === 404) return "not-open";
      if (!r?.json || typeof r.json.status !== "number") return undefined;
      return { status: r.json.status, body: r.json.body, items: items(r.json.items) };
    },
    async next(chat, wait = WAIT_SECONDS, stop, after) {
      const r = await ask("POST", at(chat, "/next"), { wait, ...(after === undefined ? {} : { after }) }, stop);
      if (r?.status === 404) return "not-open";
      return r?.json ? items(r.json.items) : undefined;
    },
    async close(chat, discard = false) {
      const status = (await ask("DELETE", at(chat), { discard }))?.status;
      return status === 200 || status === 404;
    },
  };
}
