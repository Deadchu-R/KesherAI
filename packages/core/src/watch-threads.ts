/**
 * The bounded thread projection the phone syncs to a watch (Apple WatchConnectivity `updateApplicationContext` on
 * iOS, Wear OS `DataClient.putDataItem` on Android). The phone is the only link: the watch never talks to the
 * computer, and the projection holds titles and times only, never message text. One item replaces the last, so the
 * watch always has the latest {@link WATCH_THREADS} threads and nothing older.
 */
import { createHash } from "node:crypto";
import type { ConversationSummary } from "@kesher/shared";

/** At most this many threads in the projection. */
export const WATCH_THREADS = 20;
/** Titles are cut to this many characters. */
export const WATCH_THREAD_TITLE = 60;
/** The Data Layer item path (Wear OS) and the application-context key (WatchConnectivity). */
export const WATCH_THREADS_PATH = "/kesher/threads";

/** One thread in the projection. */
export interface WatchThread {
  id: string;
  title: string;
  at: string;
  busy: boolean;
}

/** What the phone sends: `rev` lets the phone skip a send when nothing changed. */
export interface WatchThreadsProjection {
  v: 1;
  rev: string;
  threads: WatchThread[];
}

/**
 * Builds the projection: newest first, pinned first, no agent runs or test chats, at most {@link WATCH_THREADS}.
 *
 * @param all - Every saved chat.
 * @param busy - Whether a chat is working right now.
 * @returns The projection with a content revision.
 */
export function watchThreadsProjection(all: readonly ConversationSummary[], busy: (id: string) => boolean): WatchThreadsProjection {
  const threads = all
    .filter((c) => !c.run && c.test !== true)
    .slice()
    .sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, WATCH_THREADS)
    .map((c) => ({ id: c.id, title: (c.title || "").slice(0, WATCH_THREAD_TITLE), at: c.updatedAt, busy: busy(c.id) }));
  const rev = createHash("sha256").update(JSON.stringify(threads)).digest("hex").slice(0, 16);
  return { v: 1, rev, threads };
}
