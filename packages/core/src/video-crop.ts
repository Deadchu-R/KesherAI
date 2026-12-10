/**
 * Free-angle straighten and crop of a video clip (Premiere's Crop effect with a rotation, CapCut's Crop and Rotate,
 * Photoshop's Straighten): the picture is turned by any angle about its middle, then an upright rectangle is cut out of it.
 * Done as FFmpeg's `rotate` and `crop` right after the clip's quarter turn and flips (video-orient.ts), so the player
 * and the export agree. The page keeps its own copy of the small helpers in plugins/video-editor/ui/crop.js; a test
 * keeps them equal.
 *
 * Numbers are fractions of the (turned) picture: `x`, `y` the top-left corner, `w`, `h` the size; `angle` is degrees
 * clockwise (about the picture's middle), at most 45 either way (a bigger turn is the quarter turn's job).
 */
import { isSideways, type Orient } from "./video-orient.js";

/** A clip's crop and angle. The rectangle is in the picture after it has been turned by `angle`, in the same size. */
export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
  angle?: number;
}

/** The smallest share of the picture a crop may keep, so a slip of a slider never leaves nothing. */
export const MIN_CROP = 0.1;
/** The largest angle either way. */
export const MAX_ANGLE = 45;

const round = (x: number, n: number): number => Math.round(x * 10 ** n) / 10 ** n;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/**
 * The crop from what the page or a model sent, in a safe form: numbers only, the rectangle kept inside the picture and
 * at least 10% each way, the angle within 45 degrees and to a tenth.
 *
 * @param given - `{ x, y, w, h, angle? }` or anything.
 * @returns The crop, or nothing when it leaves the picture as it is.
 */
export function cleanCrop(given: unknown): Crop | undefined {
  if (!given || typeof given !== "object") return undefined;
  const g = given as Record<string, unknown>;
  const n = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const w = round(clamp(n(g.w, 1), MIN_CROP, 1), 4), h = round(clamp(n(g.h, 1), MIN_CROP, 1), 4);
  const x = round(clamp(n(g.x, 0), 0, 1 - w), 4), y = round(clamp(n(g.y, 0), 0, 1 - h), 4);
  const angle = round(clamp(n(g.angle, 0), -MAX_ANGLE, MAX_ANGLE), 1);
  if (!x && !y && w === 1 && h === 1 && !angle) return undefined;
  return { x, y, w, h, ...(angle ? { angle } : {}) };
}

/**
 * The biggest upright rectangle of a given shape that fits inside a picture turned by `angle` (so no empty corner shows),
 * centred. With no angle it is the biggest centred rectangle of that shape (a "16:9" or "1:1" crop).
 *
 * @param angle - Degrees clockwise.
 * @param W - The picture's width (any unit).
 * @param H - Its height (same unit).
 * @param aspect - Width over height of the wanted rectangle, in the same unit (use `W / H` to keep the picture's shape).
 * @returns The rectangle as fractions of the picture.
 */
export function insideRect(angle: number, W: number, H: number, aspect: number): { x: number; y: number; w: number; h: number } {
  const t = (Math.abs(angle) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : W / H;
  // A corner of the rectangle (half sides hw = a*hh and hh) must stay inside the turned picture, on both axes.
  const hh = Math.min(W / 2 / (a * c + s), H / 2 / (a * s + c));
  const hw = hh * a;
  return { x: round(0.5 - hw / W, 4), y: round(0.5 - hh / H, 4), w: round((2 * hw) / W, 4), h: round((2 * hh) / H, 4) };
}

/**
 * The crop after one drag of the box on the picture: "move" slides the whole box, a side handle ("n", "e", "s", "w") moves
 * that side and a corner handle ("nw", "ne", "se", "sw") moves two. The box stays inside the picture and at least 10% each
 * way; the angle is kept. The page has its own copy (plugins/video-editor/ui/crop.js); a test keeps them equal.
 *
 * @param c - The current crop (or nothing, the whole picture).
 * @param handle - "move" or a compass handle.
 * @param dx - The drag across, as a fraction of the picture's width.
 * @param dy - The drag down, as a fraction of the picture's height.
 * @returns The new crop, or nothing when it is back to untouched.
 */
export function dragCrop(c: Crop | undefined, handle: string, dx: number, dy: number): Crop | undefined {
  const k = cleanCrop(c) ?? { x: 0, y: 0, w: 1, h: 1 };
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return cleanCrop(k);
  let l = k.x, t = k.y, r = k.x + k.w, b = k.y + k.h;
  if (handle === "move") {
    const mx = clamp(dx, -l, 1 - r), my = clamp(dy, -t, 1 - b);
    l += mx; r += mx; t += my; b += my;
  } else {
    if (handle.includes("w")) l = clamp(l + dx, 0, r - MIN_CROP);
    if (handle.includes("e")) r = clamp(r + dx, l + MIN_CROP, 1);
    if (handle.includes("n")) t = clamp(t + dy, 0, b - MIN_CROP);
    if (handle.includes("s")) b = clamp(b + dy, t + MIN_CROP, 1);
  }
  return cleanCrop({ x: l, y: t, w: r - l, h: b - t, ...(k.angle ? { angle: k.angle } : {}) });
}

/**
 * The FFmpeg filters for a crop, to put right after the clip's turn and flips: `rotate` about the middle (same size,
 * black corners) then `crop` (all numbers, at even sizes). Empty for none.
 *
 * @param c - A cleaned crop.
 * @returns For example `,rotate=0.05236:ow=iw:oh=ih:c=black,crop=trunc(iw*0.8/2)*2:...`.
 */
export function cropFilter(c?: Crop): string {
  if (!c) return "";
  const f = (v: number): string => v.toFixed(4);
  const turn = c.angle ? `,rotate=${((c.angle * Math.PI) / 180).toFixed(5)}:ow=iw:oh=ih:c=black` : "";
  const cut = c.w < 1 || c.h < 1 || c.x || c.y ? `,crop=trunc(iw*${f(c.w)}/2)*2:trunc(ih*${f(c.h)}/2)*2:trunc(iw*${f(c.x)}/2)*2:trunc(ih*${f(c.y)}/2)*2` : "";
  return turn + cut;
}

/**
 * The export's frame when the whole edit is one crop: every stretch comes from the opened video with the same turn and the
 * same crop, nothing is added, so the output has the cropped picture's own shape (no bars). Anything else keeps the frame
 * of the opened video, and a cropped clip is fitted into it.
 *
 * @param w - The opened video's width.
 * @param h - Its height.
 * @param segments - The stretches (`src` names another file's clip).
 * @param extras - How many other clips are added to the edit.
 * @returns The frame's width and height (even), or nothing when it does not apply.
 */
export function croppedFrame(w: number, h: number, segments: ReadonlyArray<{ src?: number; orient?: Orient; crop?: Crop }>, extras: number): { w: number; h: number } | undefined {
  const first = segments[0];
  if (extras || !first?.crop) return undefined;
  const same = JSON.stringify([first.orient ?? null, first.crop]);
  if (!segments.every((g) => !g.src && g.crop && JSON.stringify([g.orient ?? null, g.crop]) === same)) return undefined;
  const side = isSideways(first.orient);
  const bw = side ? h : w, bh = side ? w : h;
  // Turning by an angle keeps the picture's size, so the crop's share of the turned picture is the output's share.
  return { w: Math.max(2, Math.round((bw * first.crop.w) / 2) * 2), h: Math.max(2, Math.round((bh * first.crop.h) / 2) * 2) };
}
