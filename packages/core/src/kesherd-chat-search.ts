/**
 * The ranking of the search across chats, moved into kesherd (docs/KESHERD.md). With `kesherd.enabled` on and kesherd
 * running, its `GET /v1/chat-search` reads the chat files and ranks them, so every passage is not cut into words again
 * on this process's event loop at each search. Off (the default), not running, too old, too slow, an odd answer or a
 * different set of chats: {@link ConversationSearch} ranks them itself as before.
 */
import { isKesherdChatSearch, type KesherdChatSearch } from "@kesher/shared";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdChatSearchOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 11 s: it gives up by itself after 10 s). */
  timeoutMs?: number;
}

/** kesherd is asked in the address; past this the request would pass its 8 KiB head limit. */
const MAX_QUERY = 6000;

/** One search, as {@link ConversationSearch} asks for it. */
export interface ChatSearchAsk {
  /** The library folder. */
  dir: string;
  /** The words, trimmed. */
  query: string;
  /** The chats searched, in list order. */
  ids: string[];
  /** The incognito chats, which are left out. */
  skip: string[];
  /** How many results (1 to 50). */
  limit: number;
}

/**
 * The hits from kesherd, ranked as the TypeScript ranks them (equal scores in list order), at most `limit`.
 *
 * @param ask - What to search.
 * @param o - Whether and where kesherd runs.
 * @returns undefined when kesherd cannot answer, or searched other chats than these.
 */
export async function askKesherdChatSearch(ask: ChatSearchAsk, o: KesherdChatSearchOptions): Promise<KesherdChatSearch["hits"] | undefined> {
  if (!o.enabled) return undefined;
  try {
    const params = new URLSearchParams({ dir: ask.dir, q: ask.query, limit: String(ask.limit), ...(ask.skip.length ? { skip: ask.skip.join(",") } : {}) }).toString();
    if (params.length > MAX_QUERY) return undefined;
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/chat-search?${params}`, { headers: { authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(o.timeoutMs ?? 11_000) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const body: unknown = await r.json();
    if (!isKesherdChatSearch(body) || body.chats !== ask.ids.length) return undefined;
    const place = new Map(ask.ids.map((id, i) => [id, i]));
    if (!body.hits.every((h) => place.has(h.id) && (h.role === "user" || h.role === "assistant"))) return undefined;
    return [...body.hits].sort((a, b) => b.score - a.score || place.get(a.id)! - place.get(b.id)!).slice(0, ask.limit);
  } catch {
    return undefined;
  }
}
