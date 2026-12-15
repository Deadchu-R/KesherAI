/**
 * The phone's outbox (task r-20261214-68): what the phone could not hand to the paired computer waits here, and the
 * heavy work (transcription, vision) goes to the computer when it can be reached instead of running on the phone.
 *
 * Pairing (QR + device keys, routes/pair.ts) and the way to the computer (home network first, then Tailscale, then the
 * relay: lan-first.ts) already exist; this file only decides what to keep, when to try again and where a job runs.
 * Pure logic, so the Android app and the web page share it and it is tested without a phone.
 */
import type { LinkRoute } from "./lan-first.js";

/** What a waiting item is: a post shared from another app, or a heavy job for the computer. */
export type OutboxKind = "share" | "transcribe" | "vision";

/** One waiting item. `payload` is the caller's (a shared post, an audio file's path, a picture's path). */
export interface PhoneOutboxItem<T = unknown> {
  id: string;
  kind: OutboxKind;
  /** When it was kept (ms). */
  at: number;
  /** Failed sends so far. */
  tries: number;
  /** Not before this time (ms). */
  nextAt: number;
  payload: T;
}

/** At most this many items wait; the oldest leave first. */
export const OUTBOX_MAX = 50;

/** An item older than this (7 days) is dropped. */
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The wait after a failed send: 5 s, doubling, at most 10 minutes. */
export function outboxBackoffMs(tries: number): number {
  return Math.min(10 * 60 * 1000, 5000 * 2 ** Math.max(0, tries - 1));
}

/**
 * Keeps one more item.
 *
 * @param box - The outbox as it is.
 * @param item - The new item (same id: replaces the old one).
 * @param now - The time (ms).
 * @returns The new outbox, oldest first, at most {@link OUTBOX_MAX} items, none older than {@link OUTBOX_MAX_AGE_MS}.
 */
export function outboxAdd<T>(box: readonly PhoneOutboxItem<T>[], item: PhoneOutboxItem<T>, now: number): PhoneOutboxItem<T>[] {
  const kept = box.filter((i) => i.id !== item.id && now - i.at < OUTBOX_MAX_AGE_MS);
  kept.push(item);
  return kept.slice(-OUTBOX_MAX);
}

/** The items whose time to try again has come, oldest first. */
export function outboxDue<T>(box: readonly PhoneOutboxItem<T>[], now: number): PhoneOutboxItem<T>[] {
  return box.filter((i) => i.nextAt <= now && now - i.at < OUTBOX_MAX_AGE_MS);
}

/**
 * Notes a send's result.
 *
 * @param box - The outbox.
 * @param id - The item that was tried.
 * @param ok - It went through (it leaves the outbox).
 * @param now - The time (ms).
 * @returns The new outbox.
 */
export function outboxDone<T>(box: readonly PhoneOutboxItem<T>[], id: string, ok: boolean, now: number): PhoneOutboxItem<T>[] {
  if (ok) return box.filter((i) => i.id !== id);
  return box.map((i) => (i.id === id ? { ...i, tries: i.tries + 1, nextAt: now + outboxBackoffMs(i.tries + 1) } : i));
}

/**
 * Whether an error means "the computer could not be reached" (keep the item and try later), not "the computer said no".
 *
 * @param e - What a fetch threw, or an HTTP status.
 */
export function isUnreachable(e: unknown): boolean {
  if (typeof e === "number") return e === 0 || e === 502 || e === 503 || e === 504;
  if (!(e instanceof Error)) return false;
  return e.name === "TypeError" || e.name === "AbortError" || e.name === "TimeoutError" || /failed to fetch|network|load failed|timed? ?out|^50[234]$/i.test(e.message);
}

/** A job the phone could run itself or hand to the computer. */
export interface OffloadJob {
  kind: "transcribe" | "vision";
  /** The input's size (bytes). */
  bytes: number;
}

/** Where a job runs: on the computer now, on the phone now, or kept until the computer answers. */
export type OffloadPlan = "desktop" | "phone" | "queue";

/** Above this size a job counts as heavy even through the relay (1 MB audio is about a minute of speech). */
export const OFFLOAD_HEAVY_BYTES = 1024 * 1024;

/** Through the relay, inputs above this wait for a direct way (home network or Tailscale). */
export const OFFLOAD_RELAY_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Where a heavy job runs.
 *
 * - The computer answers directly (home network or Tailscale): it runs there.
 * - Only the relay answers: small inputs go through it; big ones wait for a direct way, unless the phone can do it.
 * - Nothing answers: the phone does a small job itself if it can, anything else waits in the outbox.
 *
 * @param job - The job.
 * @param route - How the paired computer can be reached now (undefined: not at all).
 * @param phoneCan - The phone has a model for this job (Gemini Nano, the system's speech).
 */
export function offloadPlan(job: OffloadJob, route: LinkRoute | undefined, phoneCan: boolean): OffloadPlan {
  const heavy = job.bytes > OFFLOAD_HEAVY_BYTES;
  if (route === "lan" || route === "tailscale") return "desktop";
  if (route === "relay") {
    if (job.bytes <= OFFLOAD_RELAY_MAX_BYTES) return "desktop";
    return phoneCan ? "phone" : "queue";
  }
  return phoneCan && !heavy ? "phone" : "queue";
}

/** The job kind for a shared file, by its type: audio and video are transcribed, pictures are looked at. */
export function offloadKind(mime: string): OffloadJob["kind"] | undefined {
  if (/^(audio|video)\//.test(mime)) return "transcribe";
  if (/^image\//.test(mime)) return "vision";
  return undefined;
}
