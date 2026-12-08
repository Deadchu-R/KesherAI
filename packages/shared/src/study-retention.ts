/**
 * Spaced-repetition tuning from the student's own review history: how much she really remembered when a card came
 * back, compared with the retention the schedule aims for (FSRS "desired retention", 0.9 by default). The result is a
 * SUGGESTION to show; nothing here changes a setting. Pure functions, shared by the computer and the phone.
 */
import type { StudyReview } from "./study.js";

/** FSRS default desired retention, used when no other target is known. */
export const DEFAULT_RETENTION = 0.9;
/** Lowest and highest target ever suggested (below 0.8 she forgets too much; above 0.95 the workload explodes). */
export const RETENTION_MIN = 0.8;
export const RETENTION_MAX = 0.95;
/** Fewest real reviews (a day or more after the last one) before a suggestion is made. */
export const RETENTION_MIN_REVIEWS = 60;
/** Biggest step of one suggestion. */
const MAX_STEP = 0.05;

/**
 * A desired retention made safe: not a number becomes the default, anything else is kept inside 0.80 to 0.95 and
 * rounded to whole percents.
 * @param v the value (from a setting, a request or a synced course)
 */
export function clampRetention(v: unknown): number {
  const n = typeof v === "number" ? v : Number.NaN;
  if (!Number.isFinite(n)) return DEFAULT_RETENTION;
  return Math.round(Math.min(RETENTION_MAX, Math.max(RETENTION_MIN, n)) * 100) / 100;
}

/**
 * The target a course's schedule uses: its own setting, or the default (0.90) when it has none.
 * @param course the course (only its `retention` is read)
 */
export function courseRetention(course: { retention?: number } | undefined): number {
  return course?.retention === undefined ? DEFAULT_RETENTION : clampRetention(course.retention);
}

/** What the history says. */
export interface RetentionStats {
  /** Reviews counted: seen again a day or more after the last time. */
  n: number;
  /** Of those, how many she remembered (any answer but "again"). */
  recalled: number;
  /** recalled / n, 0 to 1 (0 when n is 0). */
  observed: number;
}

/** The suggestion; `change` says what to do and `reason` why, for the screen to word in Hebrew and English. */
export interface RetentionSuggestion extends RetentionStats {
  /** The target the schedule uses now. */
  current: number;
  /** The suggested target (equal to `current` when nothing should change). */
  suggested: number;
  change: "wait" | "keep" | "raise" | "lower";
}

/**
 * How much she remembered at the moment a card came back. Same-day repeats are left out (they measure short-term
 * memory, not what the schedule aims for).
 * @param reviews the course's review history
 */
export function retentionStats(reviews: StudyReview[]): RetentionStats {
  let n = 0;
  let recalled = 0;
  for (const r of reviews) {
    if (!(r.elapsedDays >= 1) || !(r.rating >= 1 && r.rating <= 4)) continue;
    n++;
    if (r.rating > 1) recalled++;
  }
  return { n, recalled, observed: n ? recalled / n : 0 };
}

/**
 * Suggest a desired retention. If she remembers clearly less than the target, aim higher (cards come back sooner); if
 * clearly more, aim lower (fewer reviews for the same result). "Clearly" means the gap is bigger than 1.5 standard
 * errors and at least 3 points (raise) or 5 points (lower), so noise never moves it. Needs at least
 * `RETENTION_MIN_REVIEWS` real reviews.
 * @param reviews the review history
 * @param current the target now in use
 */
export function suggestRetention(reviews: StudyReview[], current = DEFAULT_RETENTION): RetentionSuggestion {
  const s = retentionStats(reviews);
  const base = { ...s, current, suggested: current };
  if (s.n < RETENTION_MIN_REVIEWS) return { ...base, change: "wait" };
  const gap = s.observed - current;
  const se = Math.sqrt((s.observed * (1 - s.observed)) / s.n) || 0.01;
  const round = (v: number) => Math.round(v * 100) / 100;
  if (gap < -0.03 && -gap > 1.5 * se) {
    const to = Math.min(RETENTION_MAX, round(current + Math.min(MAX_STEP, -gap / 2)));
    return to > current ? { ...base, suggested: to, change: "raise" } : { ...base, change: "keep" };
  }
  if (gap > 0.05 && gap > 1.5 * se) {
    const to = Math.max(RETENTION_MIN, round(current - Math.min(MAX_STEP, gap / 2)));
    return to < current ? { ...base, suggested: to, change: "lower" } : { ...base, change: "keep" };
  }
  return { ...base, change: "keep" };
}
