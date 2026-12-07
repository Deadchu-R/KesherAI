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

// ---- Board layout (2026-12-07: index.html carried all ~582 boards' markup; the canvas now builds a board's DOM only
// when it comes near the screen, so its place must be known without the DOM). Real world pixels, as rendered. ----

/** Artboard widths: the 1280 px desktop picture and the 390 px phone picture. */
export const AB_WIDTH = { desktop: 1280, phone: 390 };
/** Gap between a board's desktop and phone artboards. */
export const AB_GAP = 80;
/** Gap between a redesign's old board and its new one. */
export const PAIR_GAP = 240;
/** Gaps between boards on the canvas: across, and between rows (room for the label above a board). */
export const COL_GAP = 200;
export const ROW_GAP = 520;
/** One column's width: a plain board (desktop + gap + phone). */
export const UNIT_WIDTH = AB_WIDTH.desktop + AB_GAP + AB_WIDTH.phone;
/** An artboard's height when its picture size is unknown. */
export const FALLBACK_HEIGHT = 200;

/**
 * Places items in a row from the right edge (the page is RTL: the first item sits at the right).
 * @param {number[]} widths The items' widths.
 * @param {number} gap The gap between items.
 * @returns {{w:number, xs:number[]}} The row's width and each item's left edge.
 */
function rowRtl(widths, gap) {
  const w = widths.reduce((n, x) => n + x, 0) + gap * Math.max(0, widths.length - 1);
  let right = w;
  const xs = widths.map((x) => { const at = right - x; right = at - gap; return at; });
  return { w, xs };
}

/**
 * Where a board's artboards sit inside its box: desktop then phone (from the right), and for a redesign the old board
 * ("before") then the new one. The same function sizes the board in the published index (site-html.ts) and places it
 * in the browser, so the two always agree.
 * @param {{a: Array<{vp:string,w?:number,h?:number}>, old?: {a: Array<{vp:string,w?:number,h?:number}>}}} b The
 *   board's pictures (`vp` desktop or phone, `w`/`h` the picture's pixel size) and its old board's.
 * @returns {{w:number, h:number, vers: Array<{x:number,w:number,h:number,old:boolean}>, abs: Array<{x:number,y:number,w:number,h:number,old:boolean,i:number}>}}
 *   The box size; one entry per version (old/new, empty for a plain board); one per artboard with `i` its index in
 *   its own board's pictures.
 */
export function unitLayout(b) {
  const sets = b.old ? [{ old: true, a: b.old.a }, { old: false, a: b.a }] : [{ old: false, a: b.a }];
  const sized = sets.map((s) => {
    const ws = s.a.map((p) => AB_WIDTH[p.vp === "phone" ? "phone" : "desktop"]);
    const hs = s.a.map((p, i) => (p.w && p.h ? Math.round(ws[i] * p.h / p.w) : FALLBACK_HEIGHT));
    const row = rowRtl(ws, AB_GAP);
    return { ...s, ws, hs, row, h: Math.max(0, ...hs) };
  });
  const outer = rowRtl(sized.map((s) => s.row.w), PAIR_GAP);
  const vers = [];
  const abs = [];
  sized.forEach((s, k) => {
    const x0 = outer.xs[k];
    if (b.old) vers.push({ x: x0, w: s.row.w, h: s.h, old: s.old });
    s.ws.forEach((w, i) => abs.push({ x: x0 + s.row.xs[i], y: 0, w, h: s.hs[i], old: s.old, i }));
  });
  return { w: outer.w, h: Math.max(0, ...sized.map((s) => s.h)), vers, abs };
}

/**
 * Places boards in rows like a wrapping RTL flex row: as many as fit the width (`cols` plain boards), each row as tall
 * as its tallest board, the first board of a row at the right edge.
 * @param {Array<{w:number,h:number}>} sizes The boards' sizes, in order.
 * @param {number} cols Columns (from columnsFor).
 * @returns {{w:number, h:number, pos: Array<{x:number,y:number}>}} The area's size and each board's top-left corner.
 */
export function flowLayout(sizes, cols) {
  const w = Math.max(cols * UNIT_WIDTH + (cols - 1) * COL_GAP, ...sizes.map((s) => s.w));
  const pos = [];
  let y = 0, right = w, rowH = 0, inRow = 0;
  for (const s of sizes) {
    if (inRow && right - s.w < 0) { y += rowH + ROW_GAP; right = w; rowH = 0; inRow = 0; }
    pos.push({ x: right - s.w, y });
    right -= s.w + COL_GAP;
    rowH = Math.max(rowH, s.h);
    inRow++;
  }
  return { w, h: sizes.length ? y + rowH : 0, pos };
}

/**
 * The part of the world on screen, grown by a margin of screen pixels on every side.
 * @param {{x:number,y:number,s:number}} v The view.
 * @param {{w:number,h:number}} stage The viewport size.
 * @param {number} [margin] Screen pixels around the viewport that count as near.
 * @returns {{x:number,y:number,w:number,h:number}} The world rectangle.
 */
export function worldView(v, stage, margin = 0) {
  return { x: (-margin - v.x) / v.s, y: (-margin - v.y) / v.s, w: (stage.w + 2 * margin) / v.s, h: (stage.h + 2 * margin) / v.s };
}

/**
 * Whether two rectangles overlap.
 * @param {{x:number,y:number,w:number,h:number}} a One rectangle.
 * @param {{x:number,y:number,w:number,h:number}} b The other.
 * @returns {boolean} True when they overlap.
 */
export function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
