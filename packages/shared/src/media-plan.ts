/**
 * Image budget math for the planned `kesher-media` Rust crate (napi-rs): the same plan the crate will run
 * (smart downscale, then an optional Lanczos zoom crop), so the saving can be measured before the native code ships.
 */

/** Longest side sent to the model, in px. */
export const MEDIA_MAX_SIDE = 1568;

/** A picture size in px. */
export interface MediaSize {
  width: number;
  height: number;
}

/** A crop box inside a picture, in px. */
export interface MediaCrop extends MediaSize {
  x: number;
  y: number;
}

/** Visual tokens for a picture (the usual w*h/750 estimate, after the 1568 px limit). */
export function visualTokens(width: number, height: number): number {
  const s = Math.min(1, MEDIA_MAX_SIDE / Math.max(width, height));
  return Math.ceil((Math.round(width * s) * Math.round(height * s)) / 750);
}

/** Smart downscale: the long side becomes `maxSide`, the shape stays. Smaller pictures are not enlarged. */
export function planDownscale(width: number, height: number, maxSide = MEDIA_MAX_SIDE): MediaSize & { scaled: boolean } {
  const long = Math.max(width, height);
  if (!(long > maxSide)) return { width, height, scaled: false };
  const s = maxSide / long;
  return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)), scaled: true };
}

/** Zoom: a crop box (clamped inside the picture) around a centre; the crate then resizes it with Lanczos. */
export function planZoom(src: MediaSize, cx: number, cy: number, factor: number): MediaCrop {
  const f = Math.max(1, factor);
  const width = Math.max(1, Math.round(src.width / f));
  const height = Math.max(1, Math.round(src.height / f));
  const x = Math.min(Math.max(0, Math.round(cx - width / 2)), src.width - width);
  const y = Math.min(Math.max(0, Math.round(cy - height / 2)), src.height - height);
  return { x, y, width, height };
}

/** Share of visual tokens saved (0..1) versus sending the original at full size. */
export function tokenSaving(width: number, height: number): number {
  const full = Math.ceil((width * height) / 750);
  return full <= 0 ? 0 : 1 - visualTokens(width, height) / full;
}
