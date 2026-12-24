/**
 * The watch's chats (Roee 12.12: "allow the watch to write to chats through the phone's key, not only approvals and
 * status"). Small answers sized for a watch and for one Data Layer message (the phone relays at most 64 KB):
 * - `GET /api/watch/chats`: the latest chats (id, title, when, whether it is working), at most {@link WATCH_CHATS}.
 * - `GET /api/watch/chats/:id`: one chat's title, whether it is working, and its last messages (text only, cut).
 * - `POST /api/watch/chats/:id/messages` {text}: writes a message (at most {@link WATCH_TEXT_MAX} characters).
 * - `POST /api/watch/chats/:id/stop`: stops the chat's turn.
 *
 * Reached through the phone's key only (the phone relays them for the watch, WearRelay.rpcPath in the notify plugin's
 * core): a watch's own `kw_` key never opens them (watch-tokens.ts `watchScopeAllows`, auth.ts). Agent runs and test
 * chats are left out of the list; a high-risk approval still needs the phone (routes/watch-pairing.ts).
 */
import type { FastifyInstance } from "fastify";
import type { AgentEvent, ConversationSummary } from "@kesher/shared";

/** At most this many chats in the watch's list. */
export const WATCH_CHATS = 15;
/** At most this many messages in one chat's view. */
export const WATCH_MESSAGES = 6;
/** Each message in the view is cut to this many characters. */
export const WATCH_MESSAGE_CHARS = 600;
/** The longest message a watch may write. */
export const WATCH_TEXT_MAX = 1000;

/** What the watch chat routes need from the server. */
export interface WatchChatsDeps {
  /** Every saved chat (newest first or not: the routes sort). */
  list: () => readonly ConversationSummary[];
  /** One chat's summary, or undefined when there is none. */
  summary: (id: string) => ConversationSummary | undefined;
  /** One chat's step log (from memory when open, else from its file), or undefined when there is none. */
  events: (id: string) => Promise<readonly AgentEvent[] | undefined>;
  /** The last messages of a chat that is not open, as kesherd read them; undefined: read them from {@link events}. */
  saved?: (id: string) => Promise<WatchMessage[] | undefined>;
  /** Whether the chat is working on a turn right now. */
  busy: (id: string) => boolean;
  /** Writes a message to the chat (as from the phone); throws "not found" for an unknown chat. */
  send: (id: string, text: string) => Promise<void>;
  /** Stops the chat's turn; false when there is no such chat. */
  stop: (id: string) => Promise<boolean>;
}

/** One message in the watch's view of a chat. */
export type WatchMessage = { role: "user" | "assistant"; text: string };

/** One chat in the watch's list. */
export interface WatchChatRow {
  id: string;
  title: string;
  at: string;
  busy: boolean;
}

/**
 * The watch's chat list: newest first, pinned ones first, no agent runs or test chats, titles cut to 60 characters.
 *
 * @param all - Every saved chat.
 * @param busy - Whether a chat is working right now.
 * @returns At most {@link WATCH_CHATS} rows.
 */
export function watchChatRows(all: readonly ConversationSummary[], busy: (id: string) => boolean): WatchChatRow[] {
  return all
    .filter((c) => !c.run && c.test !== true)
    .slice()
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, WATCH_CHATS)
    .map((c) => ({ id: c.id, title: (c.title || "").slice(0, 60), at: c.updatedAt, busy: busy(c.id) }));
}

/**
 * A chat's last messages for the watch: user and assistant text only, each cut to {@link WATCH_MESSAGE_CHARS}
 * characters, oldest first.
 *
 * @param events - The chat's step log.
 * @returns At most {@link WATCH_MESSAGES} messages.
 */
export function watchChatMessages(events: readonly AgentEvent[]): Array<{ role: "user" | "assistant"; text: string }> {
  const out: Array<{ role: "user" | "assistant"; text: string }> = [];
  for (let i = events.length - 1; i >= 0 && out.length < WATCH_MESSAGES; i--) {
    const e = events[i]!;
    if (e.type !== "user" && e.type !== "assistant") continue;
    const text = e.text.trim();
    if (!text) continue;
    out.unshift({ role: e.type, text: text.length > WATCH_MESSAGE_CHARS ? `${text.slice(0, WATCH_MESSAGE_CHARS - 1)}…` : text });
  }
  return out;
}

/**
 * Registers the watch chat routes.
 *
 * @param app - Fastify instance (the remote auth hook is already registered).
 * @param d - The chats, their logs, send and stop.
 */
export async function watchChatRoutes(app: FastifyInstance, d: WatchChatsDeps): Promise<void> {
  app.get("/api/watch/chats", async () => ({ chats: watchChatRows(d.list(), d.busy) }));

  app.get<{ Params: { id: string } }>("/api/watch/chats/:id", async (req, reply) => {
    const c = d.summary(req.params.id);
    const saved = c ? await d.saved?.(req.params.id) : undefined;
    const events = c && !saved ? await d.events(req.params.id) : undefined;
    const messages = saved ?? (events ? watchChatMessages(events) : undefined);
    if (!c || !messages) return reply.code(404).send({ error: "Conversation not found" });
    return { id: c.id, title: (c.title || "").slice(0, 60), busy: d.busy(c.id), messages };
  });

  app.post<{ Params: { id: string }; Body: { text?: unknown } | undefined }>("/api/watch/chats/:id/messages", async (req, reply) => {
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text) return reply.code(400).send({ error: "Empty message" });
    if (text.length > WATCH_TEXT_MAX) return reply.code(413).send({ error: `At most ${WATCH_TEXT_MAX} characters from a watch.` });
    if (!d.summary(req.params.id)) return reply.code(404).send({ error: "Conversation not found" });
    try {
      await d.send(req.params.id, text);
      return { ok: true };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(/not found/i.test(msg) ? 404 : 409).send({ error: msg });
    }
  });

  app.post<{ Params: { id: string } }>("/api/watch/chats/:id/stop", async (req, reply) => {
    if (!(await d.stop(req.params.id))) return reply.code(404).send({ error: "Conversation not found" });
    return { ok: true };
  });
}
