/**
 * Figma-like zoom and pan for a design canvas (Roee, 7.12): the pure math, shared by the app's Designs canvas
 * (apps/web/src/pages/DesignCanvas.tsx) and the public static design site (tools/design/), so both behave the same.
 *
 * The view is `{ x, y, zoom }`: a canvas point `(cx, cy)` is drawn at screen point `(x + cx * zoom, y + cy * zoom)`,
 * measured from the viewport's top-left corner. The math is physical (left to right), so it is the same in a Hebrew
 * (RTL) page; the caller keeps the transformed layer `dir="ltr"` with `transform-origin: 0 0`.
 * No DOM here: everything is tested on its own (canvas-view.test.ts).
 */

/** Where the canvas is: its offset in screen pixels and its zoom (1 = 100%). */
export interface CanvasView {
  x: number;
  y: number;
  zoom: number;
}

/** A width and a height in pixels. */
export interface CanvasSize {
  w: number;
  h: number;
}

/** The zoom limits (10% to 400%) and the step of the + / − buttons and keys. */
export const CANVAS_ZOOM = { min: 0.1, max: 4, step: 1.25 } as const;

/** The % label's menu: exact zooms to jump to (plus "fit all", which the caller adds). */
export const CANVAS_ZOOM_PRESETS: readonly number[] = [0.25, 0.5, 1, 2];

/** How far an arrow key pans, in screen pixels (Shift: five times as far). */
export const CANVAS_ARROW_STEP = 60;

/** The view before anything is known: no offset, 100%. */
export const CANVAS_START: CanvasView = { x: 0, y: 0, zoom: 1 };

const finite = (n: unknown, d: number): number => (typeof n === "number" && Number.isFinite(n) ? n : d);

/**
 * @param zoom - Any zoom (NaN and infinities become 1).
 * @returns The zoom inside {@link CANVAS_ZOOM}'s limits.
 */
export function clampZoom(zoom: number): number {
  return Math.min(CANVAS_ZOOM.max, Math.max(CANVAS_ZOOM.min, finite(zoom, 1)));
}

/**
 * A stored view made safe (a missing or broken value gives the start view).
 *
 * @param raw - Anything (e.g. parsed from session storage).
 */
export function safeCanvasView(raw: unknown): CanvasView {
  const v = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return { x: finite(v.x, 0), y: finite(v.y, 0), zoom: clampZoom(finite(v.zoom, 1)) };
}

/**
 * Zooms by a factor while the screen point `(px, py)` stays over the same canvas point (zoom toward the cursor).
 *
 * @param v - The current view.
 * @param factor - How much to multiply the zoom by (>1 zooms in).
 * @param px - The anchor's x in viewport pixels.
 * @param py - The anchor's y in viewport pixels.
 */
export function zoomAt(v: CanvasView, factor: number, px: number, py: number): CanvasView {
  const zoom = clampZoom(v.zoom * finite(factor, 1));
  const k = zoom / v.zoom;
  return { x: px - (px - v.x) * k, y: py - (py - v.y) * k, zoom };
}

/**
 * Sets an exact zoom (100%, or a typed value) around an anchor point.
 *
 * @param v - The current view.
 * @param zoom - The wanted zoom.
 * @param px - The anchor's x in viewport pixels.
 * @param py - The anchor's y in viewport pixels.
 */
export function zoomTo(v: CanvasView, zoom: number, px: number, py: number): CanvasView {
  return zoomAt(v, clampZoom(zoom) / v.zoom, px, py);
}

/**
 * @param v - The current view.
 * @param dx - Screen pixels to move right.
 * @param dy - Screen pixels to move down.
 */
export function panBy(v: CanvasView, dx: number, dy: number): CanvasView {
  return { x: v.x + finite(dx, 0), y: v.y + finite(dy, 0), zoom: v.zoom };
}

/**
 * The zoom factor of one wheel event: smooth for a trackpad, about one {@link CANVAS_ZOOM} step per mouse notch.
 *
 * @param deltaY - The event's `deltaY` (negative = away from the user = zoom in).
 * @param deltaMode - The event's `deltaMode` (0 pixels, 1 lines, 2 pages).
 */
export function wheelZoomFactor(deltaY: number, deltaMode = 0): number {
  const px = finite(deltaY, 0) * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  // Large jumps (a fast wheel) are capped so one event never zooms more than about two steps.
  return Math.exp(-Math.max(-200, Math.min(200, px)) * 0.002);
}

/**
 * The view that shows all the content, centred, with a margin; never above 100% (small content is not blown up).
 *
 * @param content - The content's size in canvas pixels.
 * @param viewport - The viewport's size in screen pixels.
 * @param pad - The margin in screen pixels on every side.
 */
export function fitView(content: CanvasSize, viewport: CanvasSize, pad = 16): CanvasView {
  const cw = Math.max(1, finite(content.w, 1)), ch = Math.max(1, finite(content.h, 1));
  const vw = Math.max(1, finite(viewport.w, 1) - 2 * pad), vh = Math.max(1, finite(viewport.h, 1) - 2 * pad);
  const zoom = clampZoom(Math.min(1, vw / cw, vh / ch));
  return { x: pad + (vw - cw * zoom) / 2, y: pad + Math.max(0, (vh - ch * zoom) / 2), zoom };
}

/** Two touch points in viewport pixels. */
export type PinchPoints = readonly [{ x: number; y: number }, { x: number; y: number }];

/**
 * A two-finger move: zooms by the change in the fingers' distance around their midpoint, and pans by how far the
 * midpoint moved.
 *
 * @param v - The view when the previous points were read.
 * @param prev - The two points before.
 * @param next - The two points now.
 */
export function pinchView(v: CanvasView, prev: PinchPoints, next: PinchPoints): CanvasView {
  const dist = (p: PinchPoints) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  const mid = (p: PinchPoints) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
  const d0 = dist(prev), d1 = dist(next);
  const m0 = mid(prev), m1 = mid(next);
  const zoomed = d0 > 0 ? zoomAt(v, d1 / d0, m0.x, m0.y) : v;
  return panBy(zoomed, m1.x - m0.x, m1.y - m0.y);
}

/**
 * What a key does to the view: `+` / `=` zoom in, `-` zooms out (around the viewport's centre), `0` fits everything,
 * `1` is 100%, the arrows pan (Shift: farther). The arrows move the view's content the way the arrow points, the
 * same in Hebrew and English.
 *
 * @param v - The current view.
 * @param key - The event's `key`.
 * @param viewport - The viewport's size.
 * @param content - The content's size (for `0`).
 * @param shift - Whether Shift is held.
 * @returns The new view, or undefined for a key it does not handle.
 */
export function keyView(v: CanvasView, key: string, viewport: CanvasSize, content: CanvasSize, shift = false): CanvasView | undefined {
  const cx = viewport.w / 2, cy = viewport.h / 2;
  const step = CANVAS_ARROW_STEP * (shift ? 5 : 1);
  switch (key) {
    case "+":
    case "=":
      return zoomAt(v, CANVAS_ZOOM.step, cx, cy);
    case "-":
    case "_":
      return zoomAt(v, 1 / CANVAS_ZOOM.step, cx, cy);
    case "0":
      return fitView(content, viewport);
    case "1":
      return zoomTo(v, 1, cx, cy);
    case "ArrowLeft":
      return panBy(v, step, 0);
    case "ArrowRight":
      return panBy(v, -step, 0);
    case "ArrowUp":
      return panBy(v, 0, step);
    case "ArrowDown":
      return panBy(v, 0, -step);
    default:
      return undefined;
  }
}

/**
 * Where a canvas box is on the screen (for the fixed-size controls drawn over the zoomed content).
 *
 * @param v - The view.
 * @param box - The box in canvas pixels (`x`, `y`, `w`, `h`).
 */
export function toScreen(v: CanvasView, box: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
  return { x: v.x + box.x * v.zoom, y: v.y + box.y * v.zoom, w: box.w * v.zoom, h: box.h * v.zoom };
}

/** A placed box on the canvas, in canvas pixels. */
export interface CanvasBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Whether a canvas box touches the viewport (with a margin), so only those are drawn.
 *
 * @param v - The view.
 * @param box - The box in canvas pixels.
 * @param viewport - The viewport's size.
 * @param margin - Extra screen pixels around the viewport that still count.
 */
export function boxVisible(v: CanvasView, box: CanvasBox, viewport: CanvasSize, margin = 200): boolean {
  const s = toScreen(v, box);
  return s.x + s.w >= -margin && s.y + s.h >= -margin && s.x <= viewport.w + margin && s.y <= viewport.h + margin;
}

/**
 * A flowing grid: boxes go left to right and wrap to a new row when the next would pass `maxRowW` (a box wider than
 * that gets a row of its own). Each row is as tall as its tallest box.
 *
 * @param sizes - Each box's size in canvas pixels, in order.
 * @param maxRowW - The widest a row may be.
 * @param gap - The space between boxes and between rows.
 * @returns The boxes in the same order, and the whole content's size (for "fit all").
 */
export function flowLayout(sizes: readonly CanvasSize[], maxRowW: number, gap: number): { boxes: CanvasBox[]; size: CanvasSize } {
  const boxes: CanvasBox[] = [];
  let x = 0, y = 0, rowH = 0, w = 0;
  for (const s of sizes) {
    if (x > 0 && x + s.w > maxRowW) {
      y += rowH + gap;
      x = 0;
      rowH = 0;
    }
    boxes.push({ x, y, w: s.w, h: s.h });
    x += s.w + gap;
    rowH = Math.max(rowH, s.h);
    w = Math.max(w, x - gap);
  }
  return { boxes, size: { w, h: boxes.length ? y + rowH : 0 } };
}

/** The fixed-size action bar (never zoomed): its height and least width in screen pixels, the gap under the board, and the lowest zoom that shows it. */
export const CANVAS_BAR = { h: 52, minW: 220, gap: 6, minZoom: 0.2 } as const;

/**
 * Whether a board's Approve / Reject bar is drawn at all (Roee, 8.12: at a low zoom several bars stacked over the
 * pictures): only for the selected or hovered board, only when it has buttons, and only at a zoom where the bar
 * (which keeps its size) is small against the board.
 *
 * @param o.zoom - The canvas zoom.
 * @param o.selected - The board was tapped or clicked.
 * @param o.hovered - The pointer is over the board (or over its bar).
 * @param o.actions - The board has buttons to show.
 */
export function barVisible(o: { zoom: number; selected: boolean; hovered: boolean; actions: boolean }): boolean {
  return o.actions && (o.selected || o.hovered) && o.zoom >= CANVAS_BAR.minZoom;
}

/**
 * Where the bar sits: always under the board (never over a picture), left-aligned with it and kept inside the viewport
 * sideways. Returns undefined when the board is out of sight or the bar would not fit under it inside the viewport (the
 * selected board's bar then shows in the floating strip at the bottom of the canvas instead).
 *
 * @param v - The view.
 * @param box - The part of the board the bar belongs to, in canvas pixels (its bottom edge is the line the bar hangs from).
 * @param viewport - The viewport's size.
 */
export function barPlacement(v: CanvasView, box: CanvasBox, viewport: CanvasSize): { left: number; top: number; maxWidth: number } | undefined {
  const s = toScreen(v, box);
  const top = s.y + s.h + CANVAS_BAR.gap;
  if (s.x + s.w < 0 || s.x > viewport.w || s.y + s.h < 0 || top + CANVAS_BAR.h > viewport.h) return undefined;
  const left = Math.max(4, Math.min(s.x, viewport.w - CANVAS_BAR.minW - 4));
  return { left, top, maxWidth: Math.max(Math.min(CANVAS_BAR.minW, viewport.w - 8), Math.min(s.w, viewport.w - left - 4)) };
}

/**
 * The board under a screen point (the hover and tap test), the last drawn one when boards overlap.
 *
 * @param v - The view.
 * @param at - The point in viewport pixels.
 * @param boxes - The boards with their ids and boxes in canvas pixels.
 * @returns The id of the board under the point, or undefined.
 */
export function boardAt(v: CanvasView, at: { x: number; y: number }, boxes: ReadonlyArray<{ id: string; box: CanvasBox }>): string | undefined {
  const cx = (at.x - v.x) / v.zoom, cy = (at.y - v.y) / v.zoom;
  for (let i = boxes.length - 1; i >= 0; i--) {
    const { id, box } = boxes[i]!;
    if (cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h) return id;
  }
  return undefined;
}
