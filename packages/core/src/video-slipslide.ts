/**
 * Slip and slide edits on one video track (Premiere / Resolve), as a pure library: no imports, no mutation.
 *
 * A clip is `{ id, start, duration, sourceIn, sourceLength }`: `start` is where it sits on the timeline,
 * `duration` how long it plays, `sourceIn` where in the source media it begins, and `sourceLength` the
 * whole length of that media. A clip is valid when `sourceIn >= 0` and `sourceIn + duration <= sourceLength`.
 *
 * - `slip` moves the window inside the source: `sourceIn` shifts, the clip stays put on the timeline.
 * - `slide` moves the clip on the timeline and trims the clip before and after by the same amount, so an
 *   interior clip keeps its duration and the track's first start and last end stay put. The neighbours
 *   never go under {@link MIN_CLIP} and never run out of source. A first or last clip has one neighbour,
 *   so only that side trims and the clip's own start moves with it.
 */

/** One clip on a track: where it sits, how long it plays, and where it comes from in its source media. */
export interface Clip {
  id: string;
  /** Where the clip starts on the timeline. */
  start: number;
  /** How long the clip plays. */
  duration: number;
  /** Where in the source media the clip begins. */
  sourceIn: number;
  /** The whole length of the source media. */
  sourceLength: number;
}

/** The smallest length a neighbour may be trimmed to by a slide. */
export const MIN_CLIP = 0.1;

const round = (x: number): number => Math.round(x * 1e6) / 1e6;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** The result of a slip: a new clip, and a reason when the move was clamped. */
export interface SlipResult {
  clip: Clip;
  reason?: string;
}

/** The result of a slide: a new track, and a reason when the move was clamped. */
export interface SlideResult {
  track: Clip[];
  reason?: string;
}

/**
 * Moves a clip's window inside its source by `delta` (positive: later in the source), without moving it
 * on the timeline. `sourceIn` is clamped to `[0, sourceLength - duration]`, so the window never leaves
 * the media. The input clip is not changed.
 *
 * @param clip - The clip to slip.
 * @param delta - How far to move `sourceIn`, in the same unit as the clip's times.
 * @returns A new clip and, when the move was clamped, a short reason.
 */
export function slip(clip: Clip, delta: number): SlipResult {
  if (!Number.isFinite(delta)) return { clip: { ...clip }, reason: "delta is not a number" };
  const hi = Math.max(0, clip.sourceLength - clip.duration);
  const wanted = clip.sourceIn + delta;
  const sourceIn = round(clamp(wanted, 0, hi));
  if (sourceIn === wanted) return { clip: { ...clip, sourceIn } };
  return { clip: { ...clip, sourceIn }, reason: sourceIn === 0 ? "clamped: start of the source" : "clamped: end of the source" };
}

/**
 * Slides a clip on the track by `delta` (positive: later), trimming the clip before it by `delta` and
 * the clip after it by `-delta`, so the clip keeps its duration and the track's ends stay put. The move
 * is clamped so no neighbour goes under `minLength` and no neighbour's source runs out; a first or last
 * clip has one neighbour, so only that side trims and the clip's own start moves with it. The input
 * track is not changed.
 *
 * @param track - The clips on one track, in timeline order.
 * @param clipId - The id of the clip to slide.
 * @param delta - How far to move the clip, in the same unit as the clips' times.
 * @param minLength - The smallest length a neighbour may be trimmed to. Defaults to {@link MIN_CLIP}.
 * @returns A new track and, when the move was clamped, a short reason.
 */
export function slide(track: readonly Clip[], clipId: string, delta: number, minLength: number = MIN_CLIP): SlideResult {
  const copy = (): Clip[] => track.map((c) => ({ ...c }));
  if (!Number.isFinite(delta)) return { track: copy(), reason: "delta is not a number" };
  const i = track.findIndex((c) => c.id === clipId);
  if (i < 0) return { track: copy(), reason: `no clip "${clipId}"` };
  if (delta === 0) return { track: copy() };

  const prev = track[i - 1];
  const next = track[i + 1];
  const min = Math.max(0, minLength);

  // The furthest the clip may go each way, and why it stops there.
  let maxRight = Infinity;
  let maxLeft = Infinity;
  let rightWhy = "";
  let leftWhy = "";
  const limit = (side: "right" | "left", amount: number, why: string): void => {
    if (side === "right" && amount < maxRight) {
      maxRight = amount;
      rightWhy = why;
    } else if (side === "left" && amount < maxLeft) {
      maxLeft = amount;
      leftWhy = why;
    }
  };

  if (prev) {
    // Moving right extends the previous clip into its source; moving left trims it.
    limit("right", Math.max(0, prev.sourceLength - (prev.sourceIn + prev.duration)), "previous clip runs out of source");
    limit("left", Math.max(0, prev.duration - min), "previous clip would go under the minimum length");
  }
  if (next) {
    // Moving right trims the next clip's head; moving left extends it backwards into its source.
    limit("right", Math.max(0, next.duration - min), "next clip would go under the minimum length");
    limit("left", Math.max(0, next.sourceIn), "next clip runs out of source at its start");
  }
  if (!prev && delta < 0) limit("left", Math.max(0, track[i]!.start), "clip would start before the track");

  const actual = round(clamp(delta, -maxLeft, maxRight));
  const reason = actual !== delta ? (delta > 0 ? rightWhy : leftWhy) || "clamped" : undefined;

  const out = copy();
  if (prev) out[i - 1] = { ...prev, duration: round(prev.duration + actual) };
  if (next) out[i + 1] = { ...next, start: round(next.start + actual), sourceIn: round(next.sourceIn + actual), duration: round(next.duration - actual) };
  out[i] = { ...track[i]!, start: round(track[i]!.start + actual) };
  return { track: out, ...(reason ? { reason } : {}) };
}
