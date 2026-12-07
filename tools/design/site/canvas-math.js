// Zoom and pan math for the design-document canvas (tools/design/site/canvas.js). Pure functions, no DOM, so they are
// tested in node (tools/design/canvas-math.test.ts) and served unchanged to the browser as an ES module.
//
// A view is { x, y, s }: the canvas ("world") is drawn at screen point (x, y) with scale s, so a world point w lands
// on the screen at x + w.x * s, y + w.y * s. All screen points are relative to the canvas viewport's top-left corner;
// the math is the same in RTL (the page direction only changes where the boards sit inside the world).

/** Smallest and largest zoom. */
export const MIN_SCALE = 0.02;
export const MAX_SCALE = 4;

/**
 * Keeps a scale inside the allowed range.
 * @param {number} s The wanted scale.
 * @returns {number} The scale, between MIN_SCALE and MAX_SCALE.
 */
export function clampScale(s) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number.isFinite(s) ? s : 1));
}

/**
 * Zooms to a new scale so that the world point under a screen point stays under it (zoom toward the cursor).
 * @param {{x:number,y:number,s:number}} v The current view.
 * @param {number} px Screen x of the fixed point.
 * @param {number} py Screen y of the fixed point.
 * @param {number} s2 The new scale (clamped).
 * @returns {{x:number,y:number,s:number}} The new view.
 */
export function zoomAt(v, px, py, s2) {
  const s = clampScale(s2);
  const wx = (px - v.x) / v.s;
  const wy = (py - v.y) / v.s;
  return { x: px - wx * s, y: py - wy * s, s };
}

/**
 * The scale after one wheel event: a smooth exponential step, larger for a mouse wheel than for a trackpad pinch.
 * @param {number} s The current scale.
 * @param {number} deltaY The wheel's deltaY.
 * @param {number} deltaMode 0 pixels, 1 lines, 2 pages (WheelEvent.deltaMode).
 * @param {boolean} pinch True for ctrlKey wheels (how browsers report a trackpad pinch).
 * @returns {number} The new scale (clamped).
 */
export function wheelScale(s, deltaY, deltaMode, pinch) {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const k = pinch ? 0.01 : 0.0015;
  return clampScale(s * Math.exp(-Math.max(-200, Math.min(200, px)) * k));
}

/**
 * The view after a two-finger move: scaled by the change in finger distance, and moved with the fingers' midpoint.
 * @param {{x:number,y:number,s:number}} v The view at the previous finger positions.
 * @param {{x:number,y:number}} a0 First finger before.
 * @param {{x:number,y:number}} b0 Second finger before.
 * @param {{x:number,y:number}} a1 First finger now.
 * @param {{x:number,y:number}} b1 Second finger now.
 * @returns {{x:number,y:number,s:number}} The new view.
 */
export function pinchView(v, a0, b0, a1, b1) {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const s = clampScale(d0 > 0 ? v.s * (d1 / d0) : v.s);
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const wx = (m0.x - v.x) / v.s;
  const wy = (m0.y - v.y) / v.s;
  return { x: m1.x - wx * s, y: m1.y - wy * s, s };
}

/**
 * The view that shows a world rectangle whole, centred, with a margin.
 * @param {{x:number,y:number,w:number,h:number}} r The world rectangle.
 * @param {{w:number,h:number}} stage The viewport size.
 * @param {number} [pad] Screen margin on every side.
 * @param {number} [max] The largest scale to use (1 = never enlarge past 100%).
 * @returns {{x:number,y:number,s:number}} The view.
 */
export function fitRect(r, stage, pad = 24, max = 1) {
  const w = Math.max(1, stage.w - 2 * pad);
  const h = Math.max(1, stage.h - 2 * pad);
  const s = clampScale(Math.min(max, w / Math.max(1, r.w), h / Math.max(1, r.h)));
  return { x: (stage.w - r.w * s) / 2 - r.x * s, y: (stage.h - r.h * s) / 2 - r.y * s, s };
}

/**
 * The first view of a canvas: its full width fits, its top at the top (a long canvas is then read downwards).
 * @param {{w:number,h:number}} world The world size.
 * @param {{w:number,h:number}} stage The viewport size.
 * @param {number} [pad] Screen margin.
 * @param {number} [max] The largest scale.
 * @returns {{x:number,y:number,s:number}} The view.
 */
export function fitWidth(world, stage, pad = 24, max = 1) {
  const s = clampScale(Math.min(max, Math.max(1, stage.w - 2 * pad) / Math.max(1, world.w)));
  return { x: (stage.w - world.w * s) / 2, y: pad, s };
}

/**
 * Keeps part of the world on screen, so a fling never loses the canvas.
 * @param {{x:number,y:number,s:number}} v The view.
 * @param {{w:number,h:number}} world The world size.
 * @param {{w:number,h:number}} stage The viewport size.
 * @param {number} [keep] Screen pixels of the world that stay visible on each axis.
 * @returns {{x:number,y:number,s:number}} The view, moved back when needed.
 */
export function clampPan(v, world, stage, keep = 80) {
  const ww = world.w * v.s;
  const wh = world.h * v.s;
  const kx = Math.min(keep, ww);
  const ky = Math.min(keep, wh);
  return {
    x: Math.min(stage.w - kx, Math.max(kx - ww, v.x)),
    y: Math.min(stage.h - ky, Math.max(ky - wh, v.y)),
    s: v.s,
  };
}

/**
 * Where a world rectangle is on the screen.
 * @param {{x:number,y:number,w:number,h:number}} r The world rectangle.
 * @param {{x:number,y:number,s:number}} v The view.
 * @returns {{x:number,y:number,w:number,h:number}} The screen rectangle.
 */
export function toScreen(r, v) {
  return { x: v.x + r.x * v.s, y: v.y + r.y * v.s, w: r.w * v.s, h: r.h * v.s };
}

/**
 * Whether an artboard's picture should load now: it is on screen (or within a margin of it) and drawn large enough to
 * see. Pictures load as the reader zooms in and pans, so a zoomed-out canvas of hundreds of boards stays light.
 * @param {{x:number,y:number,w:number,h:number}} r The artboard in world coordinates.
 * @param {{x:number,y:number,s:number}} v The view.
 * @param {{w:number,h:number}} stage The viewport size.
 * @param {number} [minPx] The smallest on-screen width worth loading.
 * @param {number} [margin] Extra screen pixels around the viewport that count as visible (loads just ahead of a pan).
 * @returns {boolean} True to load.
 */
export function shouldLoad(r, v, stage, minPx = 48, margin = 300) {
  const q = toScreen(r, v);
  if (q.w < minPx) return false;
  return q.x < stage.w + margin && q.x + q.w > -margin && q.y < stage.h + margin && q.y + q.h > -margin;
}

/** A thumbnail's size against its picture (site-thumbs.ts SITE_THUMB_SCALE). */
export const THUMB_SCALE = 0.4;

/**
 * Which picture an artboard needs now: none (out of sight or too small), its small WebP while that is not stretched
 * past its own pixels on this screen, else the full PNG. A board without a thumbnail loads its PNG once in sight.
 * @param {{x:number,y:number,w:number,h:number}} r The artboard in world coordinates.
 * @param {{x:number,y:number,s:number}} v The view.
 * @param {{w:number,h:number}} stage The viewport size.
 * @param {number} dpr The screen's device pixel ratio.
 * @param {boolean} hasThumb Whether the board has a thumbnail.
 * @returns {"none"|"thumb"|"full"} The picture to show.
 */
export function pictureFor(r, v, stage, dpr, hasThumb) {
  if (!shouldLoad(r, v, stage)) return "none";
  const ratio = Number.isFinite(dpr) && dpr > 0 ? Math.min(dpr, 3) : 1;
  return hasThumb && v.s * ratio <= THUMB_SCALE * 1.15 ? "thumb" : "full";
}

/** Zoom steps for the + and − buttons and keys. */
const STEPS = [0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/**
 * The next zoom step up or down from a scale.
 * @param {number} s The current scale.
 * @param {1|-1} dir 1 to zoom in, -1 to zoom out.
 * @returns {number} The next step (the current scale at either end).
 */
export function stepScale(s, dir) {
  if (dir > 0) return STEPS.find((x) => x > s * 1.001) ?? MAX_SCALE;
  for (let i = STEPS.length - 1; i >= 0; i--) if (STEPS[i] < s * 0.999) return STEPS[i];
  return MIN_SCALE;
}

/**
 * How many board columns the canvas gets for a viewport width: one on a phone, more on a wide screen.
 * @param {number} stageWidth The viewport width in CSS pixels.
 * @returns {number} Columns (1 to 3).
 */
export function columnsFor(stageWidth) {
  return stageWidth < 700 ? 1 : stageWidth < 1600 ? 2 : 3;
}
