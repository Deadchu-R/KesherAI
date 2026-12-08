/**
 * Title animation for the video export (the editor's text "In / Out"). The page (plugins/video-editor/ui/textanim.js)
 * edits and previews it; a test keeps the two the same.
 */

/** Fade (the default and what an older text does), none, rise (in from below, out upward) or drop (the other way round). */
export type TextAnimKind = "fade" | "none" | "rise" | "drop";
/** How long each of the in and out takes. */
export type TextAnimSpeed = "fast" | "normal" | "slow";

/** The animation of one text: a missing field is the default (fade, normal). */
export interface TextAnim {
  anim?: Exclude<TextAnimKind, "fade">;
  animSpeed?: Exclude<TextAnimSpeed, "normal">;
}

const KINDS: readonly string[] = ["fade", "none", "rise", "drop"];
/** Seconds one way for each speed. */
export const TEXT_ANIM_SECONDS: Record<TextAnimSpeed, number> = { fast: 0.12, normal: 0.25, slow: 0.5 };
/** How far a sliding text travels, as a share of the frame's height. */
export const TEXT_ANIM_TRAVEL = 0.05;

/**
 * A safe animation from anything sent: only a known kind and speed; the defaults are dropped.
 *
 * @param given - Untrusted input (`anim` and `animSpeed`).
 * @returns The cleaned animation (possibly empty).
 */
export function cleanTextAnim(given: unknown): TextAnim {
  const g = (given && typeof given === "object" ? given : {}) as Record<string, unknown>;
  const out: TextAnim = {};
  if (typeof g.anim === "string" && KINDS.includes(g.anim) && g.anim !== "fade") out.anim = g.anim as TextAnim["anim"];
  if (typeof g.animSpeed === "string" && g.animSpeed in TEXT_ANIM_SECONDS && g.animSpeed !== "normal") out.animSpeed = g.animSpeed as TextAnim["animSpeed"];
  return out;
}

/**
 * Seconds each of the in and out takes: the speed's, at most a third of the text's time; 0 for "none".
 *
 * @param a - The text's animation.
 * @param duration - How long the text shows, in seconds.
 */
export function textAnimSeconds(a: TextAnim, duration: number): number {
  if (a.anim === "none") return 0;
  return Math.max(0, Math.min(TEXT_ANIM_SECONDS[a.animSpeed ?? "normal"], (Number.isFinite(duration) ? duration : 0) / 3));
}

/**
 * The FFmpeg pieces for one text laid over the frame.
 *
 * @param a - The text's animation.
 * @param start - Second the text comes in.
 * @param end - Second the text is gone.
 * @returns `fades`: filters to put after `format=rgba` (with a leading comma, empty for "none"); `y`: the overlay's y
 * expression (`0` when the text does not slide). Every number is written by us, so nothing typed reaches the graph.
 */
export function textAnimFilter(a: TextAnim, start: number, end: number): { fades: string; y: string } {
  const d = textAnimSeconds(a, end - start);
  if (!(d > 0)) return { fades: "", y: "0" };
  const fades = `,fade=t=in:st=${start.toFixed(3)}:d=${d.toFixed(3)}:alpha=1,fade=t=out:st=${(end - d).toFixed(3)}:d=${d.toFixed(3)}:alpha=1`;
  const dir = a.anim === "rise" ? 1 : a.anim === "drop" ? -1 : 0;
  if (!dir) return { fades, y: "0" };
  const px = (dir * TEXT_ANIM_TRAVEL).toFixed(3);
  const s = start.toFixed(3), e = (end - d).toFixed(3), dd = d.toFixed(3);
  return { fades, y: `if(lt(t,${s}+${dd}),H*${px}*(1-(t-${s})/${dd}),if(gt(t,${e}),-H*${px}*(t-${e})/${dd},0))` };
}
