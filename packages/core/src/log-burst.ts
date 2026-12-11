/**
 * Log burst deduplicator (design board LogsIgnoredSurging): identical lines that arrive inside one time
 * window collapse into a single surge bucket keyed by the line's pattern hash, so a storm of repeats costs
 * one bucket instead of thousands of entries. Each bucket carries what a surge needs — how many lines fell
 * in (count), when the burst started (firstSeen) and a few of the original lines in full (sampleLines) —
 * and the log reader emits them alongside the patterns and their ignore tags.
 */
import { createHash } from "node:crypto";
import { maskMessage, SURGE_MIN_LINES } from "./log-patterns.js";

/** One collapsed burst: lines of one pattern hash inside a single window. */
export interface SurgeBucket {
  /** The bucket's key: a short hash of the lines' masked pattern, so numbers and ids don't split a burst. */
  patternHash: string;
  /** How many lines fell into this bucket. */
  count: number;
  /** When the bucket's first line arrived (ms). */
  firstSeen: number;
  /** Up to {@link SAMPLE_LINES} of the bucket's original lines, in arrival order. */
  sampleLines: string[];
}

/** How long one window is: lines of one pattern within it of each other collapse into one bucket. */
export const BURST_WINDOW_MS = 1000;

/** How many of a bucket's lines are kept in full. */
export const SAMPLE_LINES = 3;

/** How many buckets the reader emits at most, biggest first, so a busy log cannot flood the response. */
export const SURGES_MAX = 100;

/**
 * The bucket key of a line: a short hash of its masked shape, so `task 1 failed` and `task 2 failed`
 * land in the same bucket.
 *
 * @param msg - A log message.
 * @returns A stable hash of the line's pattern (16 hex characters, the same shape as a pattern id).
 */
export function patternHashOf(msg: string): string {
  return createHash("sha1").update(maskMessage(msg)).digest("hex").slice(0, 16);
}

/**
 * Collapse bursts: group lines by pattern hash and window them, one bucket per pattern per window. A window
 * opens at a pattern's first line and takes every later line of that pattern within `windowMs` of it, so
 * 2,000 identical lines arriving in one second become one bucket with count 2,000. The first
 * `samples` lines of each bucket are kept in full; the rest are only counted.
 *
 * @param entries - The lines (`msg`) with their arrival time in ms (`t`), oldest first; entries with no
 *   time cannot be windowed and are left out.
 * @param opts.windowMs - Window length in ms (default {@link BURST_WINDOW_MS}).
 * @param opts.samples - Sample lines kept per bucket (default {@link SAMPLE_LINES}).
 * @returns The buckets, in the order they opened.
 */
export function surgeBuckets(
  entries: readonly { msg: string; t?: number }[],
  opts: { windowMs?: number; samples?: number } = {},
): SurgeBucket[] {
  const windowMs = opts.windowMs ?? BURST_WINDOW_MS;
  const samples = Math.max(0, opts.samples ?? SAMPLE_LINES);
  const open = new Map<string, SurgeBucket>();
  const out: SurgeBucket[] = [];
  for (const e of entries) {
    if (e.t === undefined) continue;
    const hash = patternHashOf(e.msg);
    const cur = open.get(hash);
    if (cur && e.t - cur.firstSeen <= windowMs) {
      cur.count++;
      if (cur.sampleLines.length < samples) cur.sampleLines.push(e.msg);
      continue;
    }
    const bucket: SurgeBucket = { patternHash: hash, count: 1, firstSeen: e.t, sampleLines: samples ? [e.msg] : [] };
    open.set(hash, bucket);
    out.push(bucket);
  }
  return out;
}

/**
 * The surge buckets worth emitting next to the patterns and their ignore tags: only bursts of at least
 * {@link SURGE_MIN_LINES} identical lines (a trickle of one-off lines is not a surge), biggest first, at
 * most {@link SURGES_MAX} of them.
 *
 * @param entries - The lines (`msg`) with their arrival time in ms (`t`), oldest first.
 * @param opts - The same window and sample options as {@link surgeBuckets}.
 * @returns The biggest bursts first, bounded in number.
 */
export function topSurges(
  entries: readonly { msg: string; t?: number }[],
  opts: { windowMs?: number; samples?: number } = {},
): SurgeBucket[] {
  return surgeBuckets(entries, opts)
    .filter((b) => b.count >= SURGE_MIN_LINES)
    .sort((a, b) => b.count - a.count)
    .slice(0, SURGES_MAX);
}
