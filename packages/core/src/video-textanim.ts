/**
 * Title animation for the video export (the editor's text "In / Out"). The page (plugins/video-editor/ui/textanim.js)
 * edits and previews it; a test keeps the two the same.
 */

/**
 * Fade (the default and what an older text does), none, rise (in from below, out upward), drop (the other way round),
 * type (typewriter: letter after letter appears at once) or letters (each letter fades in, one after the other).
 */
export type TextAnimKind = "fade" | "none" | "rise" | "drop" | "type" | "letters" | "wave" | "bounce";
/** How long each of the in and out takes. */
export type TextAnimSpeed = "fast" | "normal" | "slow";

/** The animation of one text: a missing field is the default (fade, normal). */
export interface TextAnim {
  anim?: Exclude<TextAnimKind, "fade">;
  animSpeed?: Exclude<TextAnimSpeed, "normal">;
}

const KINDS: readonly string[] = ["fade", "none", "rise", "drop", "type", "letters", "wave", "bounce"];
/** Seconds one way for each speed. */
export const TEXT_ANIM_SECONDS: Record<TextAnimSpeed, number> = { fast: 0.12, normal: 0.25, slow: 0.5 };
/** Letters per second for the typed kinds, by speed. */
export const TYPE_CPS: Record<TextAnimSpeed, number> = { fast: 28, normal: 16, slow: 8 };
/** The most of the text's time the typing may take (the rest it stays whole, then goes out). */
export const TYPE_SHARE = 0.7;
/** Seconds one letter takes to fade in for "letters". */
export const LETTER_FADE = 0.18;
/** The most pieces (letter groups) one typed text is cut into. */
export const MAX_PIECES = 48;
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

/** Whether the animation is one of the typed kinds (typewriter or letter by letter). */
export function isTyped(a: TextAnim): boolean {
  return a.anim === "type" || a.anim === "letters";
}

/** How high a wave crest / bounce hop lifts a piece, as a share of the frame's height. */
export const WAVE_AMP = 0.02;
export const BOUNCE_AMP = 0.04;
/** Seconds one wave cycle takes, by speed. */
export const WAVE_PERIOD: Record<TextAnimSpeed, number> = { fast: 0.5, normal: 0.9, slow: 1.6 };
/** Radians the wave is behind for each next piece (reading order, so it runs right to left for Hebrew). */
export const WAVE_PHASE = 0.6;
/** Seconds between one piece's hop and the next, and how long one hop takes, by speed. */
export const BOUNCE_STEP: Record<TextAnimSpeed, number> = { fast: 0.03, normal: 0.06, slow: 0.12 };
export const BOUNCE_HOP: Record<TextAnimSpeed, number> = { fast: 0.25, normal: 0.4, slow: 0.7 };

/** Whether the animation moves each piece up and down (wave or bounce). */
export function isWavy(a: TextAnim): boolean {
  return a.anim === "wave" || a.anim === "bounce";
}

/**
 * How far piece `i` (in reading order, so right to left for Hebrew) is lifted at timeline second `now`, as a share of the
 * frame's height (negative = up). The page's `pieceOffset` does the same sums.
 *
 * @param a - The text's animation.
 * @param i - The piece's index.
 * @param start - Second the text comes in.
 * @param now - The second asked for.
 */
export function pieceOffset(a: TextAnim, i: number, start: number, now: number): number {
  const sp = a.animSpeed ?? "normal";
  if (a.anim === "wave") return -WAVE_AMP * Math.sin((2 * Math.PI * (now - start)) / WAVE_PERIOD[sp] - i * WAVE_PHASE);
  if (a.anim === "bounce") {
    const u = Math.min(1, Math.max(0, (now - start - i * BOUNCE_STEP[sp]) / BOUNCE_HOP[sp]));
    return -BOUNCE_AMP * 4 * u * (1 - u);
  }
  return 0;
}

/** The same as `pieceOffset` for FFmpeg: an expression in `t` (and `main_h`) giving the lift in pixels; "0" when not wavy. */
export function pieceOffsetExpr(a: TextAnim, i: number, start: number): string {
  const sp = a.animSpeed ?? "normal";
  const s = start.toFixed(3);
  if (a.anim === "wave") return `-main_h*${WAVE_AMP.toFixed(4)}*sin(2*PI*(t-${s})/${WAVE_PERIOD[sp].toFixed(3)}-${(i * WAVE_PHASE).toFixed(4)})`;
  if (a.anim === "bounce") {
    const u = `clip((t-${s}-${(i * BOUNCE_STEP[sp]).toFixed(3)})/${BOUNCE_HOP[sp].toFixed(3)},0,1)`;
    return `-main_h*${(BOUNCE_AMP * 4).toFixed(4)}*${u}*(1-${u})`;
  }
  return "0";
}

/**
 * One piece of a typed text:a rectangle `[x, y, w, h]` of the text's picture (a letter, or a few letters of one
 * line), listed in the order they appear. The page measures them from the letters it draws.
 */
export type Piece = [number, number, number, number];

/**
 * Safe pieces from anything sent: at most MAX_PIECES rectangles of whole numbers inside a 16384 px frame.
 *
 * @param given - Untrusted input.
 * @returns The pieces (empty when none is usable, then the text is not typed).
 */
export function cleanPieces(given: unknown): Piece[] {
  if (!Array.isArray(given)) return [];
  const out: Piece[] = [];
  for (const g of given.slice(0, MAX_PIECES)) {
    if (!Array.isArray(g) || g.length !== 4 || !g.every((n) => typeof n === "number" && Number.isFinite(n))) continue;
    const [x, y, w, h] = g.map((n) => Math.round(n as number)) as Piece;
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > 16384 || y + h > 16384) continue;
    out.push([x, y, w, h]);
  }
  return out;
}

/**
 * The second each of `n` pieces starts to show: one after the other, the typing taking at most TYPE_SHARE of the
 * text's time. The page's `pieceTimes` does the same sums.
 *
 * @param n - How many pieces.
 * @param a - The text's animation.
 * @param start - Second the text comes in.
 * @param end - Second the text is gone.
 */
export function pieceTimes(n: number, a: TextAnim, start: number, end: number): number[] {
  const span = Math.min(n / TYPE_CPS[a.animSpeed ?? "normal"], TYPE_SHARE * Math.max(0, end - start));
  return Array.from({ length: n }, (_, i) => start + (i * span) / Math.max(1, n));
}

/**
 * The FFmpeg graph part for a text built of pieces and/or moved by keys (typed text, text keyframes): every piece is
 * cropped out of the text's picture, faded as asked, moved and scaled about the text's anchor, and laid over the video.
 * Numbers only: nothing typed reaches the graph.
 *
 * @param o.from - Label of the video so far; `o.to` the label to write.
 * @param o.src - The text picture's input label, e.g. `3:v`; `o.id` makes the labels unique.
 * @param o.pieces - The pieces (one whole-frame piece when the text is not typed): `[x, y, w, h]` in picture pixels.
 * @param o.keysExpr - Time expressions (`t` in seconds of the edit) for opacity, scale and place; missing = unchanged.
 * @param o.cy - The anchor's height as a share of the frame (the text's middle), the point scaling keeps still.
 */
export function pieceGraph(o: { from: string; to: string; src: string; id: string; pieces: readonly Piece[]; anim: TextAnim; start: number; end: number; keysExpr: { o?: string; s?: string; x?: string; y?: string }; cy: number; slideY: string }): string {
  const { pieces: ps, anim: a, start, end } = o;
  const typed = isTyped(a);
  const times = typed ? pieceTimes(ps.length, a, start, end) : ps.map(() => start);
  const d = textAnimSeconds(a, end - start);
  const f = (x: number) => x.toFixed(3);
  const n = ps.length;
  const heads = n > 1 ? `[${o.src}]format=rgba,split=${n}${ps.map((_, i) => `[${o.id}s${i}]`).join("")}` : `[${o.src}]format=rgba[${o.id}s0]`;
  const cy = Math.min(1, Math.max(0, o.cy));
  const parts = [heads];
  let prev = o.from;
  ps.forEach(([x, y, w, h], i) => {
    // The piece: cropped, faded in (letters, or the whole text's fade for the other kinds) and out.
    let chain = `[${o.id}s${i}]${n > 1 ? `crop=${w}:${h}:${x}:${y},` : ""}format=rgba`;
    if (a.anim === "letters") chain += `,fade=t=in:st=${f(times[i]!)}:d=${LETTER_FADE.toFixed(3)}:alpha=1`;
    else if (!typed && d > 0) chain += `,fade=t=in:st=${f(start)}:d=${f(d)}:alpha=1`;
    if (d > 0) chain += `,fade=t=out:st=${f(end - d)}:d=${f(d)}:alpha=1`;
    const ox = o.keysExpr.o;
    if (ox) chain += `,format=gbrap,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${ox})'`;
    const sc = o.keysExpr.s;
    // A whole (not cut) picture is scaled by its own size.
    if (sc) chain += `,scale=w='max(2,trunc(${n > 1 ? w : "iw"}*(${sc})/2)*2)':h='max(2,trunc(${n > 1 ? h : "ih"}*(${sc})/2)*2)':eval=frame`;
    parts.push(`${chain}[${o.id}p${i}]`);
    // Where it goes: its place moved by the scale about the anchor (middle of the frame across, `cy` down), then the keys' place.
    const s = sc ? `(${sc})` : "1";
    const ax = "(main_w/2)", ay = `(main_h*${cy.toFixed(4)})`;
    const xe = `${ax}+(${x}-${ax})*${s}${o.keysExpr.x ? `+(${o.keysExpr.x})*main_w` : ""}`;
    const ye = `${ay}+(${y}-${ay})*${s}${o.keysExpr.y ? `+(${o.keysExpr.y})*main_h` : ""}${o.slideY !== "0" ? `+(${o.slideY})` : ""}${isWavy(a) ? `+(${pieceOffsetExpr(a, i, start)})` : ""}`;
    const last = i === n - 1;
    parts.push(`[${prev}][${o.id}p${i}]overlay=x='${xe}':y='${ye}':eval=frame:enable='between(t,${f(times[i]!)},${f(end)})'[${last ? o.to : `${o.id}o${i}`}]`);
    prev = `${o.id}o${i}`;
  });
  return parts.join(";");
}
