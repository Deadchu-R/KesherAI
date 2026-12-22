/** Wan frame math for in-betweening two clips (X-19): lengths are 4n+1 frames, and the shared end frames are trimmed. */

/** Wan 2.2 5B makes 24 frames a second. */
export const WAN_FPS = 24;

/**
 * The nearest Wan length (4n+1 frames, at least 5) for a number of frames.
 *
 * @param frames - The frames wanted.
 * @returns A length Wan accepts.
 */
export function wanLength(frames: number): number {
  const n = Math.max(1, Math.round(((Number(frames) || 0) - 1) / 4));
  return 4 * n + 1;
}

/** What to ask Wan for between two clips, and what to cut from the result so they join without a repeated frame. */
export interface InBetweenPlan {
  /** The `length` to give Wan (4n+1), start picture = the first clip's last frame, end picture = the second clip's first frame. */
  length: number;
  /** Seconds to cut from the start of the result (one frame: the first clip's last frame is already in it). */
  trimStart: number;
  /** Seconds to cut from the end of the result (one frame: the second clip's first frame is already in it). */
  trimEnd: number;
  /** The frames that stay between the two clips. */
  keptFrames: number;
}

/**
 * Plans an in-between: both end pictures are real frames of the neighbouring clips, so Wan's first and last frames are
 * repeats; each is trimmed by 1/FPS, so the join has no stutter frame.
 *
 * @param seconds - The gap wanted between the clips.
 * @param fps - Frames a second of the clips (default 24).
 * @returns The length for Wan and the trims.
 */
export function planInBetween(seconds: number, fps = WAN_FPS): InBetweenPlan {
  const gap = Math.max(1, Math.round((Number(seconds) || 0) * fps));
  const length = wanLength(gap + 2);
  return { length, trimStart: 1 / fps, trimEnd: 1 / fps, keptFrames: length - 2 };
}
