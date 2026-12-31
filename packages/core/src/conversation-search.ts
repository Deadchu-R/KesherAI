import type { Library } from "./library.js";
import { rank, words } from "./knowledge.js";
import { guestUntrusted } from "./shared-chat.js";
import { registerCache } from "./memory-watchdog.js";
import { askKesherdChatSearch, type KesherdChatSearchOptions } from "./kesherd-chat-search.js";
import { chatSearchIndex, chatSearchPassages, type ChatSearchPassage as Passage } from "./history-db.js";

/**
 * Search across every conversation: what the user wrote and the answers,
 * ranked like the knowledge bases (BM25, Hebrew prefixes handled), with
 * the matching passage. Uses history's search index when it covers the library.
 * With kesherd on, kesherd reads and ranks them first
 * (kesherd-chat-search.ts; the same rules in Rust, `chat_search.rs`: change
 * both together).
 */

/** A result. */
export interface ConversationHit {
  id: string;
  title: string;
  updatedAt: string;
  kind: string;
  /** The matching passage, around the words. */
  snippet: string;
  /** The event it came from, to scroll to. */
  seq: number;
  role: "user" | "assistant";
  score: number;
  /** A guest wrote it (a shared chat, shared-chat.ts): their label ("Dana #3f9a"). The snippet is their words only. */
  guest?: string;
}

/** What a model may be given of a hit (ideas' "tried before"): at most this many characters of snippet. */
export const MODEL_SNIPPET_CHARS = 380;

/** Searches conversations. */
export class ConversationSearch {
  private cache = new Map<string, { updatedAt: string; passages: Passage[] }>();
  private idle?: ReturnType<typeof setTimeout>;

  /**
   * @param library - Where conversations are kept.
   * @param kesherd - The library's folder, and whether and where kesherd runs (asked at each search).
   * @param keepMs - How long after the last search the passages stay in memory.
   */
  constructor(
    private readonly library: Library,
    private readonly kesherd?: { dir: string; options: () => KesherdChatSearchOptions },
    private readonly keepMs = 5 * 60_000,
  ) {
    // Rebuilt from the saved chats when needed, so the memory watchdog may empty it.
    registerCache("conversation-search", () => this.cache.clear());
  }

  /** @returns How many chats' passages are held in memory now. */
  get held(): number {
    return this.cache.size;
  }

  private async passages(id: string, updatedAt: string): Promise<Passage[]> {
    const hit = this.cache.get(id);
    if (hit && hit.updatedAt === updatedAt) return hit.passages;
    const c = await this.library.getConversation(id).catch(() => undefined);
    const passages = chatSearchPassages(c);
    this.cache.set(id, { updatedAt, passages });
    return passages;
  }

  /**
   * @param query - Words to look for.
   * @param limit - How many results.
   * @param opts - `forModel`: the hits go to a model (not to the screen), so a guest's snippet comes inside the
   *   untrusted-content block with its speaker (shared-chat.ts guestUntrusted), within MODEL_SNIPPET_CHARS.
   * @returns The best matches, at most one per conversation, best first.
   */
  async search(query: string, limit = 20, opts: { forModel?: boolean } = {}): Promise<ConversationHit[]> {
    const q = query.trim();
    if (!q) return [];
    // Incognito chats are left out of search (as in Claude).
    const listed = this.library.listConversations();
    const convs = listed.filter((c) => !c.incognito).slice(0, 2000);
    const fast = await this.askKesherd(q, limit, listed, convs);
    if (fast) return fast.map((h) => hit(h.conv, q, h, opts.forModel));
    const terms = [...new Set(words(q))];
    if (!terms.length || !convs.length) return [];
    const indexed = chatSearchIndex(this.library)?.candidates(convs, terms);
    if (!indexed) clearTimeout(this.idle);
    const all: Array<Passage & { conv?: Summary }> = [];
    let missingCount = indexed?.count ?? 0;
    let missingWords = indexed?.wordCount ?? 0;
    for (const c of convs) {
      // Titles and tags come from the live summaries, including a just-renamed title.
      all.push({ text: c.title, seq: 0, role: "user", conv: c });
      if (c.tags?.length) all.push({ text: c.tags.join(" "), seq: 0, role: "user", conv: c });
      const passages = indexed ? indexed.byChat.get(c.id) ?? [] : await this.passages(c.id, c.updatedAt);
      for (const p of passages) {
        all.push({ ...p, conv: c });
        if (indexed) {
          missingCount--;
          missingWords -= p.wordCount ?? 0;
        }
      }
    }
    if (!indexed) {
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.cache.clear(), this.keepMs);
      this.idle.unref?.();
    } else if (missingCount > 0) {
      // Rank needs the full corpus size and total word count for BM25. Empty
      // passages supply those totals for the indexed passages with no matching term.
      const empty = { text: "", seq: 0, role: "user" as const, wordCount: 0 };
      all.push({ ...empty, wordCount: missingWords });
      for (let i = 1; i < missingCount; i++) all.push(empty);
    }
    const seen = new Set<string>();
    const out: ConversationHit[] = [];
    for (const h of rank(all, q, 400)) {
      if (!h.conv || seen.has(h.conv.id)) continue;
      seen.add(h.conv.id);
      out.push(hit(h.conv, q, h, opts.forModel));
      if (out.length >= limit) break;
    }
    return out;
  }

  /** The best passage of each matching chat from kesherd; undefined when it is off or cannot answer for these chats. */
  private async askKesherd(query: string, limit: number, listed: Summary[], convs: Summary[]) {
    const k = this.kesherd;
    const options = k?.options();
    // kesherd reads every chat in the folder, so past the 2000 searched here it is not asked.
    if (!k || !options?.enabled || convs.length === 2000 || !Number.isInteger(limit) || limit < 1 || limit > 50) return undefined;
    const hits = await askKesherdChatSearch({ dir: k.dir, query, limit, ids: convs.map((c) => c.id), skip: listed.filter((c) => c.incognito).map((c) => c.id) }, options);
    const byId = new Map(convs.map((c) => [c.id, c]));
    return hits?.map((h) => ({ conv: byId.get(h.id)!, text: h.text, seq: h.seq, role: h.role as "user" | "assistant", score: h.score, guest: h.guest || undefined }));
  }
}

type Summary = ReturnType<Library["listConversations"]>[number];

/** A ranked passage as a result. */
function hit(conv: Summary, q: string, h: Passage & { score: number }, forModel?: boolean): ConversationHit {
  const text = snippet(h.text, q);
  return {
    id: conv.id,
    title: conv.title,
    updatedAt: conv.updatedAt,
    kind: conv.kind,
    snippet: h.guest && forModel ? guestSnippet(h.guest, text) : text,
    seq: h.seq,
    role: h.role,
    score: Math.round(h.score * 100) / 100,
    ...(h.guest ? { guest: h.guest } : {}),
  };
}

/**
 * A guest's snippet for a model: marked as untrusted with its speaker, its words cut so the whole block fits in
 * MODEL_SNIPPET_CHARS (a caller that cuts the snippet never cuts off the block's closing mark).
 *
 * @param guest - The guest's label.
 * @param text - Their words around the match.
 */
export function guestSnippet(guest: string, text: string): string {
  let body = text;
  for (;;) {
    const marked = guestUntrusted(`[Guest: ${guest}]\n${body}`) ?? "";
    if (marked.length <= MODEL_SNIPPET_CHARS || !body) return marked;
    body = `${body.slice(0, Math.max(0, body.length - (marked.length - MODEL_SNIPPET_CHARS) - 1))}…`.replace(/^…$/, "");
  }
}

/**
 * The part of a passage around the first word of the query found in it.
 *
 * @param text - The passage.
 * @param query - The words.
 * @returns About 200 characters.
 */
export function snippet(text: string, query: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const lower = flat.toLowerCase();
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const at = words.map((w) => lower.indexOf(w.replace(/^[והבלמשכ](?=[֐-׿]{3,})/, ""))).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 70);
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + 200)}${start + 200 < flat.length ? "…" : ""}`;
}
