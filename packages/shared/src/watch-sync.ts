/**
 * The phone-to-watch sync envelope (r-20261205-136): one JSON shape for Android's Wearable `DataClient` and iOS's
 * `WatchConnectivity` (`updateApplicationContext` / `transferUserInfo`), so both bridges carry the same compact chat
 * list, one chat's last messages and a watch voice note (text only: the watch transcribes, no audio travels).
 * Native sides: apps/android/wear (WatchDataSync.kt) and apps/ios/WatchBridge (PhoneWatchBridge.swift).
 *
 * Pure. Nothing here carries a `kw_`/`kd_` key: {@link decodeWatchSync} refuses any payload that holds one.
 */

/** Data Layer path prefix (DataClient) and the `kind` key (WatchConnectivity dictionaries use the same names). */
export const WATCH_SYNC_PATH = "/kesher/sync";
/** At most this many chats in a synced list (same as the chat routes). */
export const SYNC_CHATS = 15;
/** At most this many messages in one synced chat. */
export const SYNC_MESSAGES = 6;
/** Each synced message is cut to this many characters. */
export const SYNC_MESSAGE_CHARS = 600;
/** A voice note's text is cut to this many characters (phone-model VOICE_NOTE_CHARS). */
export const SYNC_NOTE_CHARS = 2400;
/** A whole envelope stays under this many bytes (one Data Layer message, with room to spare). */
export const SYNC_MAX_BYTES = 60 * 1024;

/** One chat row. */
export interface SyncChatRow { id: string; title: string; at: string; busy: boolean }
/** One message of a chat. */
export interface SyncMessage { role: "user" | "assistant"; text: string }

/** Phone -> watch: the chat list. */
export interface SyncChatList { v: 1; kind: "chats"; chats: SyncChatRow[] }
/** Phone -> watch: one chat's last messages. */
export interface SyncChat { v: 1; kind: "chat"; id: string; title: string; busy: boolean; messages: SyncMessage[] }
/** Watch -> phone: a voice note (transcript), queued until the phone is reachable. */
export interface SyncNote { v: 1; kind: "note"; id: string; at: number; text: string; chat?: string }
/** Any envelope. */
export type WatchSync = SyncChatList | SyncChat | SyncNote;

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const KEY = /\bk[wd]_[A-Za-z0-9]/;

function cut(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

/** The Data Layer path / WatchConnectivity key for an envelope kind. */
export function syncPath(kind: WatchSync["kind"]): string {
  return `${WATCH_SYNC_PATH}/${kind}`;
}

/** Builds a size-limited chat list (newest first as given). */
export function buildChatList(rows: readonly SyncChatRow[]): SyncChatList {
  const chats = rows.filter((r) => ID.test(r.id)).slice(0, SYNC_CHATS).map((r) => ({ id: r.id, title: cut(r.title, 60), at: r.at, busy: r.busy }));
  return { v: 1, kind: "chats", chats };
}

/** Builds one chat's synced view: the last messages, each cut. Throws on a bad id. */
export function buildChat(id: string, title: string, busy: boolean, messages: readonly SyncMessage[]): SyncChat {
  if (!ID.test(id)) throw new Error("bad chat id");
  const last = messages.slice(-SYNC_MESSAGES).map((m) => ({ role: m.role, text: cut(m.text, SYNC_MESSAGE_CHARS) }));
  return { v: 1, kind: "chat", id, title: cut(title, 60), busy, messages: last };
}

/** Builds a watch voice note; undefined for an empty text or a bad id. */
export function buildNote(id: string, at: number, text: string, chat?: string): SyncNote | undefined {
  const t = text.trim();
  if (!t || !ID.test(id) || (chat !== undefined && !ID.test(chat))) return undefined;
  const note: SyncNote = { v: 1, kind: "note", id, at, text: cut(t, SYNC_NOTE_CHARS) };
  if (chat !== undefined) note.chat = chat;
  return note;
}

/** The JSON text of an envelope; throws when it is over {@link SYNC_MAX_BYTES}. */
export function encodeWatchSync(s: WatchSync): string {
  const json = JSON.stringify(s);
  if (new TextEncoder().encode(json).length > SYNC_MAX_BYTES) throw new Error("sync payload too large");
  return json;
}

/** Reads an envelope; undefined for anything malformed, oversize or holding a watch/device key. */
export function decodeWatchSync(json: string): WatchSync | undefined {
  if (new TextEncoder().encode(json).length > SYNC_MAX_BYTES || KEY.test(json)) return undefined;
  let o: unknown;
  try { o = JSON.parse(json); } catch { return undefined; }
  if (!o || typeof o !== "object") return undefined;
  const r = o as Record<string, unknown>;
  if (r.v !== 1) return undefined;
  if (r.kind === "chats" && Array.isArray(r.chats)) {
    const rows = r.chats.filter((c): c is SyncChatRow => !!c && typeof c.id === "string" && typeof c.title === "string" && typeof c.at === "string" && typeof c.busy === "boolean");
    return buildChatList(rows);
  }
  if (r.kind === "chat" && typeof r.id === "string" && typeof r.title === "string" && Array.isArray(r.messages)) {
    const msgs = r.messages.filter((m): m is SyncMessage => !!m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string");
    try { return buildChat(r.id, r.title, r.busy === true, msgs); } catch { return undefined; }
  }
  if (r.kind === "note" && typeof r.id === "string" && typeof r.at === "number" && typeof r.text === "string") {
    return buildNote(r.id, r.at, r.text, typeof r.chat === "string" ? r.chat : undefined);
  }
  return undefined;
}
