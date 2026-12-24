// Types of canvas-math.js (plain JS served unchanged to the design site), so TypeScript code (the app's design page,
// site-html.ts) can import it. Keep in step with canvas-math.js; its JSDoc there is the documentation.

export interface View { x: number; y: number; s: number }
export interface Size { w: number; h: number }
export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }
export interface UnitArt { vp: string; w?: number; h?: number }
export interface RowsLayout {
  w: number;
  h: number;
  rtl: boolean;
  rows: Array<{ y: number; h: number; w: number; start: number; label: Rect; boxes: Array<Rect & { s: number }> }>;
}

export const MIN_SCALE: number;
export const MAX_SCALE: number;
export const THUMB_SCALE: number;
export const AB_WIDTH: { desktop: number; phone: number };
export const AB_GAP: number;
export const PAIR_GAP: number;
export const COL_GAP: number;
export const ROW_GAP: number;
export const UNIT_WIDTH: number;
export const FALLBACK_HEIGHT: number;
export const ROWS: { label: number; gap: number; rowGap: number; minH: number; maxH: number };

export function clampScale(s: number): number;
export function zoomAt(v: View, px: number, py: number, s2: number): View;
export function wheelScale(s: number, deltaY: number, deltaMode: number, pinch: boolean): number;
export function pinchView(v: View, a0: Pt, b0: Pt, a1: Pt, b1: Pt): View;
export function fitRect(r: Rect, stage: Size, pad?: number, max?: number): View;
export function fitWidth(world: Size, stage: Size, pad?: number, max?: number): View;
export function clampPan(v: View, world: Size, stage: Size, keep?: number): View;
export function toScreen(r: Rect, v: View): Rect;
export function shouldLoad(r: Rect, v: View, stage: Size, minPx?: number, margin?: number): boolean;
export function pictureFor(r: Rect, v: View, stage: Size, dpr: number, hasThumb: boolean): "none" | "thumb" | "full";
export function stepScale(s: number, dir: 1 | -1): number;
export function columnsFor(stageWidth: number): number;
export function unitLayout(b: { a: UnitArt[]; old?: { a: UnitArt[] } }): {
  w: number; h: number;
  vers: Array<{ x: number; w: number; h: number; old: boolean }>;
  abs: Array<{ x: number; y: number; w: number; h: number; old: boolean; i: number }>;
};
export function flowLayout(sizes: Size[], cols: number): { w: number; h: number; pos: Pt[] };
export function worldView(v: View, stage: Size, margin?: number): Rect;
export function overlaps(a: Rect, b: Rect): boolean;
export function fitInSlot(size: Size, slot: Rect): Rect & { s: number };
export function rowsLayout(rows: Size[][], o?: { rtl?: boolean; label?: number; gap?: number; rowGap?: number; minH?: number; maxH?: number }): RowsLayout;
export function visibleInRows(lay: Pick<RowsLayout, "rows">, r: Rect): { rows: number[]; boards: Array<[number, number]> };
export function rowView(lay: RowsLayout, i: number, stage: Size, pad?: number, max?: number, top?: number): View;
export function rowAt(lay: RowsLayout, v: View, stage: Size): number;
export function newestFirst<T extends { iso?: string }>(boards: T[]): T[];
