import type { JobProgress } from "@kesher/shared";

/**
 * Step progress for the Images page (CH-15 follow-up). `POST /api/images` is one request that answers only when the
 * pictures are made, so the page names its request with a key of its own ({@link IMAGE_JOB_HEADER}) and asks
 * `GET /api/images/progress/:key` while it waits. The key is written here by the picture model running on this
 * computer, or, when the request went to another of the user's computers (heavy-route.ts), by the looks this computer
 * takes at that computer's own progress, with its name, so the page says who is working.
 *
 * Only small, plain values are kept (step, phase, a small preview), a few dozen requests at most, each for a limited
 * time: a key the page never asks about again is dropped by itself.
 */

/** The header a request to `POST /api/images` names its progress key with. */
export const IMAGE_JOB_HEADER = "x-kesher-job";

/** A key as the page makes them (`crypto.randomUUID()`); anything else is ignored. */
const KEY = /^[\w-]{8,64}$/;
/** Most requests kept at once, and how long one is kept after its last update (ms). */
const MAX_KEYS = 64;
const KEEP_MS = 10 * 60_000;

/** An Images request's progress: the model's step and phase, its newest preview, and the computer doing it. */
export interface ImageJobProgress extends JobProgress {
  /** Another of the user's computers that runs it; absent when it runs on this one. */
  device?: string;
}

/**
 * Reads a progress key from a request header.
 *
 * @param raw - The header's value.
 * @returns The key, or undefined when it is missing or not a plain key.
 */
export function imageJobKey(raw: unknown): string | undefined {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && KEY.test(v) ? v : undefined;
}

/** The progress of the Images requests running now, by the page's key. */
export class ImageProgress {
  private readonly jobs = new Map<string, { p: ImageJobProgress; at: number }>();

  /** @param now - The clock (tests). */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Joins an update into a request's progress (a new preview replaces the last; an update without one keeps it).
   *
   * @param key - The page's key ({@link imageJobKey}).
   * @param p - The update.
   */
  set(key: string, p: ImageJobProgress): void {
    if (!KEY.test(key)) return;
    this.sweep();
    const prev = this.jobs.get(key)?.p;
    this.jobs.delete(key);
    this.jobs.set(key, { p: { ...prev, ...p }, at: this.now() });
    while (this.jobs.size > MAX_KEYS) this.jobs.delete(this.jobs.keys().next().value!);
  }

  /**
   * @param key - The page's key.
   * @returns What is known of the request, or undefined.
   */
  get(key: string): ImageJobProgress | undefined {
    this.sweep();
    return this.jobs.get(key)?.p;
  }

  /** Forgets a request (it answered). */
  done(key: string): void {
    this.jobs.delete(key);
  }

  /** Drops requests not updated for {@link KEEP_MS}. */
  private sweep(): void {
    const old = this.now() - KEEP_MS;
    for (const [k, v] of this.jobs) if (v.at < old) this.jobs.delete(k);
  }
}
