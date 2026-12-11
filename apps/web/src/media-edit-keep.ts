/**
 * Keeps an unfinished phone media edit on this device (WORK_LIST "Tools inside the chat", remote check "connection lost
 * mid-edit: edit kept, resent"). Over remote the page can reload when the link drops (the phone app reconnects, the
 * tab is killed in the background); the edit list lives only in the editor's state, so it was lost. Now the editor
 * writes it here after every change and reads it back when the same file opens again; a finished export or a
 * confirmed "leave without exporting" removes it.
 *
 * Only the edit list and the files' prep ids are kept (no path, no media), at most {@link KEEP_MAX} edits for
 * {@link KEEP_DAYS} days, in this browser's localStorage.
 */

/** At most this many unfinished edits are kept (oldest dropped first). */
export const KEEP_MAX = 8;
/** An unfinished edit is forgotten after this many days. */
export const KEEP_DAYS = 7;

import { checkMediaEdit, type MediaEdit, type SoundOp } from "@kesher/shared";
import type { PrepInfo } from "./media-surface";
import { soundEdit } from "./media-sound";

const PREFIX = "kesher.media-edit.";

/** The part of `Storage` used here (so tests pass a plain object). */
export type KeepStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** The browser's localStorage, or undefined when it is blocked (private mode, a sandboxed frame). */
export function keepStore(): KeepStore | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** One kept edit as stored. */
interface Kept<T> {
  at: number;
  v: T;
}

/**
 * Saves an unfinished edit for a file, and drops old or extra ones.
 *
 * @param store - Where to keep it (undefined: nothing is kept).
 * @param id - The opened file's prep id.
 * @param value - The edit (JSON-safe: the edit list and the music lanes' prep ids).
 * @param now - The clock, in ms.
 */
export function keepEdit<T>(store: KeepStore | undefined, id: string, value: T, now = Date.now()): void {
  if (!store || !id) return;
  try {
    store.setItem(PREFIX + id, JSON.stringify({ at: now, v: value } satisfies Kept<T>));
    prune(store, now);
  } catch {
    // Full or blocked storage: the edit simply is not kept.
  }
}

/**
 * Reads the unfinished edit of a file, when there is one younger than {@link KEEP_DAYS} that passes `check`.
 *
 * @param store - Where it was kept.
 * @param id - The file's prep id.
 * @param check - Returns the edit when the stored value is a valid edit for this file, else undefined.
 * @param now - The clock, in ms.
 */
export function readKept<T>(store: KeepStore | undefined, id: string, check: (v: unknown) => T | undefined, now = Date.now()): T | undefined {
  if (!store || !id) return undefined;
  try {
    const raw = store.getItem(PREFIX + id);
    if (!raw) return undefined;
    const k = JSON.parse(raw) as Partial<Kept<unknown>>;
    if (typeof k.at !== "number" || now - k.at > KEEP_DAYS * 86_400_000) {
      store.removeItem(PREFIX + id);
      return undefined;
    }
    return check(k.v);
  } catch {
    return undefined;
  }
}

/**
 * Forgets the unfinished edit of a file (exported, or the user left without exporting).
 *
 * @param store - Where it was kept.
 * @param id - The file's prep id.
 */
export function dropKept(store: KeepStore | undefined, id: string): void {
  try {
    store?.removeItem(PREFIX + id);
  } catch {
    // Nothing to do.
  }
}

/** Removes edits older than {@link KEEP_DAYS}, then the oldest beyond {@link KEEP_MAX}. */
function prune(store: KeepStore, now: number): void {
  const rows: Array<{ key: string; at: number }> = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    let at = 0;
    try {
      at = Number((JSON.parse(store.getItem(key) ?? "{}") as Partial<Kept<unknown>>).at) || 0;
    } catch {
      at = 0;
    }
    rows.push({ key, at });
  }
  rows.sort((a, b) => b.at - a.at);
  rows.forEach((r, i) => {
    if (i >= KEEP_MAX || now - r.at > KEEP_DAYS * 86_400_000) store.removeItem(r.key);
  });
}

/**
 * Whether a failed request may be sent again by itself: only when it never reached the PC (the network was down),
 * so a render is never started twice.
 *
 * @param kind - The failure kind from `netFailure` (net-errors.ts).
 * @param tries - How many times it was already resent.
 * @param max - The most resends.
 */
export function mayResend(kind: string | undefined, tries: number, max = 20): boolean {
  return kind === "offline" && tries < max;
}

/** A kept video edit: the edit list and the music lanes' prepared songs (source 1 is `extras[0]`). */
export interface KeptVideo {
  edit: MediaEdit;
  extras: PrepInfo[];
}

/**
 * Checks a stored video edit: every song is a finished prep (an id, no path), and the edit is valid for that many
 * sources and does not reach past the opened file's end.
 *
 * @param v - The stored value.
 * @param duration - The opened video's length in seconds.
 */
export function checkKeptVideo(v: unknown, duration: number): KeptVideo | undefined {
  const k = v as Partial<KeptVideo> | null;
  if (!k || !Array.isArray(k.extras) || k.extras.length > 8) return undefined;
  if (!k.extras.every((x) => x && typeof x.id === "string" && /^[\w-]{1,80}$/.test(x.id) && x.state === "done")) return undefined;
  try {
    const edit = checkMediaEdit(k.edit, 1 + k.extras.length);
    if (edit.video.some((c) => c.src === 0 && c.to > duration + 0.05)) return undefined;
    return { edit, extras: k.extras };
  } catch {
    return undefined;
  }
}

/**
 * Checks a stored sound edit (the list of sound operations): it must build a valid one-source edit.
 *
 * @param v - The stored value.
 */
export function checkKeptSound(v: unknown): SoundOp[] | undefined {
  if (!Array.isArray(v) || v.length > 500) return undefined;
  try {
    checkMediaEdit(soundEdit(v as SoundOp[]), 1);
    return v as SoundOp[];
  } catch {
    return undefined;
  }
}
