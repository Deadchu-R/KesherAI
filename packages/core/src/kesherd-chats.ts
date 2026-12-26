/**
 * The chats' writes by kesherd's `ChatOwner` (docs/KESHERD.md, "Moving the live-chat owner", step 2). With
 * `kesherd.enabled` on and kesherd answering at the first write, {@link Library} hands every chat write and delete to
 * it for the rest of the run, and never writes a chat file itself at the same time: a write kesherd did not confirm is
 * sent again with the same number, then fails; after the first such try the app keeps the change in a side file
 * (`library/unsaved/`, never written by kesherd) for the next start. Only the setting turned off (which stops kesherd) gives the writes back
 * to the app, until the next start.
 */
import { randomUUID } from "node:crypto";
import type { ConversationSummary } from "@kesher/shared";
import { askKesherdStore, type KesherdPortOptions } from "./kesherd-port.js";
import { isLoopbackUrl, pickKesherd } from "./kesherd-probe.js";

/** What kesherd did with a chat command; all members absent when a later command of the chat had already been done. */
export interface ChatOwnerDone {
  /** The stamp kesherd gave a saved chat. */
  updatedAt?: string | null;
  /** The sync folder kesherd worked on, if any. */
  sync?: string | null;
  /** Why the sync folder's copy was not written. */
  copyError?: string | null;
}

/** What kesherd did with a chat's patch: {@link ChatOwnerDone}, and the chat's new summary. */
export interface ChatOwnerPatched extends ChatOwnerDone {
  /** The summary as the patched file holds it. */
  summary?: ConversationSummary;
}

/** `local`: the app does the write itself. */
export type ChatOwnerAnswer = ChatOwnerDone | "local";

/** Who writes the chat files. */
/** The app's side of kesherd's `ChatOwner`. */
export interface ChatOwnerClient {
  /**
   * Writes a chat's JSON text (built only when kesherd is the writer); with `stamp`, kesherd sets `updatedAt` and copies it to the sync folder. `unconfirmed`
   * runs once, after the first try kesherd did not confirm.
   */
  save(id: string, text: () => Promise<string>, stamp: boolean, unconfirmed?: () => Promise<void>): Promise<ChatOwnerAnswer>;
  /**
   * Applies a `PATCH` of a chat that has no open session to its file. `local` also when kesherd answered that it left it
   * to the app: nothing was written then.
   */
  patch(id: string, changes: Record<string, unknown>): Promise<ChatOwnerPatched | "local">;
  /** Deletes a chat and its copy in the sync folder. */
  remove(id: string, unconfirmed?: () => Promise<void>): Promise<ChatOwnerAnswer>;
  /**
   * The chat list kesherd holds, newest first; undefined while it is not the writer or gives none. `files` changes
   * whenever the app wrote chat files itself, so kesherd reads them again.
   */
  summaries(files: string): Promise<ConversationSummary[] | undefined>;
  /** Whether kesherd has been chosen as the writer. */
  holds(): boolean;
}

/** kesherd owns the chats and did not confirm a write: the chat stays in memory, and a later save writes it. */
export class ChatSaveError extends Error {
  /** Says what to do, in words for the user. */
  constructor() {
    super("kesherd did not save the chat. If this goes on, turn kesherd off in Settings.");
    this.name = "ChatSaveError";
  }
}

/** How long a list waits for kesherd (its first answer reads every chat file) before the app gives its own. */
const LIST_WAIT = 1000;

/** The waits between tries: kesherd restarts 1 s after a crash, and the app's close gives up after 10 s. */
const WAITS = [500, 1000, 2000, 4000];

/**
 * The app's side of `ChatOwner`.
 *
 * @param dataDir - The app's data folder (the chats are in its `library`).
 * @param source - Where kesherd is; undefined while the setting is off.
 * @param waits - The waits between tries.
 * @returns The client; it answers `local` while the app is the writer.
 */
export function kesherdChats(dataDir: string, source: () => KesherdPortOptions | undefined, waits: number[] = WAITS): ChatOwnerClient {
  const writer = randomUUID();
  let seq = 0;
  let owns: Promise<boolean> | undefined;
  let chosen = false;
  const probe = async () => {
    const o = source();
    if (!o) return false;
    return (await askKesherdStore("GET", "/store/chat", undefined, dataDir, o).catch(() => undefined))?.status === 200;
  };

  /** One try; `declined` when kesherd answered that it wrote nothing, undefined when there was no answer. */
  async function attempt(o: KesherdPortOptions, method: string, path: string, at: number, text?: string): Promise<ChatOwnerPatched | "declined" | undefined> {
    try {
      const { target } = await pickKesherd(o.target, o.link);
      if (!target.token || !isLoopbackUrl(target.url)) return undefined;
      const r = await (o.fetch ?? fetch)(`${target.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(dataDir), "x-kesher-writer": writer, "x-kesher-seq": String(at), ...(text === undefined ? {} : { "content-type": "application/json" }) },
        ...(text === undefined ? {} : { body: text }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
      });
      if (r.status === 200) return (await r.json()) as ChatOwnerDone;
      await r.body?.cancel();
      return r.status === 409 ? {} : "declined";
    } catch {
      return undefined;
    }
  }

  /** With `mayDecline`, a command kesherd answered and did not do is the app's; otherwise it is sent again. */
  async function send(method: string, path: string, build?: () => Promise<string>, unconfirmed?: () => Promise<void>, mayDecline = false): Promise<ChatOwnerPatched | "local"> {
    // Numbered when asked, so the order is the caller's.
    const at = ++seq;
    if (!(await (owns ??= probe().then((yes) => (chosen = yes))))) return "local";
    const text = await build?.();
    for (let i = 0; ; i++) {
      const o = source();
      if (!o) {
        owns = Promise.resolve((chosen = false));
        return "local";
      }
      const done = await attempt(o, method, path, at, text);
      if (done === "declined" && mayDecline) return "local";
      if (done && done !== "declined") return done;
      // A side file that cannot be written (a full disk) does not end the tries.
      if (i === 0) await unconfirmed?.().catch((e) => console.warn(`[library] could not put a chat aside: ${(e as Error).message}`));
      if (i >= waits.length) throw new ChatSaveError();
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }

  async function summaries(files: string): Promise<ConversationSummary[] | undefined> {
    const o = chosen ? source() : undefined;
    if (!o) return undefined;
    try {
      const r = await askKesherdStore("GET", `/store/chat-summaries/${files}`, undefined, dataDir, { ...o, timeoutMs: LIST_WAIT });
      const list: unknown = r?.status === 200 ? JSON.parse(r.body) : undefined;
      return Array.isArray(list) ? (list as ConversationSummary[]) : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    summaries,
    save: (id, text, stamp, unconfirmed) => send(stamp ? "POST" : "PUT", `/store/chat/${id}`, text, unconfirmed),
    // A member set to `undefined` takes it off the chat, so it is sent as null.
    patch: (id, changes) => send("POST", `/store/chat-patch/${id}`, async () => JSON.stringify(changes, (_k, v: unknown) => (v === undefined ? null : v)), undefined, true),
    remove: (id, unconfirmed) => send("DELETE", `/store/chat/${id}`, undefined, unconfirmed),
    holds: () => chosen,
  };
}
