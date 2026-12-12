// Pictures the extension sends to the model (the Lens box, the browser bridge's screenshot) are shrunk here first so
// their long side is at most 1568 px (r-20261203-33). Claude scales anything larger down on its side anyway, so the
// extra pixels only cost upload time and tokens; shrinking on the client keeps the same picture the model would see.
// Classic script (no modules): panel.html loads it before panel.js, background.js through importScripts, and the
// Firefox background through manifest.json's "scripts". kesherFitSize is pure, so node:test can run it
// (packages/core/src/browser-image-fit.test.ts).

/** The longest side, in pixels, a picture keeps before it goes to the model. */
const KESHER_MAX_SIDE = 1568;

/**
 * The size a picture shrinks to so its long side is at most `max`, keeping its aspect ratio. Never enlarges.
 *
 * @param {number} width - The picture's width in pixels.
 * @param {number} height - The picture's height in pixels.
 * @param {number} [max] - The longest side allowed (default 1568).
 * @returns {{ width: number, height: number, scaled: boolean }} The new size (at least 1x1) and whether it changed.
 */
function kesherFitSize(width, height, max = KESHER_MAX_SIDE) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const long = Math.max(w, h);
  if (!(max > 0) || long <= max) return { width: w, height: h, scaled: false };
  const k = max / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), scaled: true };
}

/**
 * Draws part of a picture onto a canvas no larger than `max` on its long side, and returns it as a Blob.
 *
 * @param {CanvasImageSource & { width: number, height: number }} src - The picture (an ImageBitmap, for example).
 * @param {{ x?: number, y?: number, w?: number, h?: number, max?: number, type?: string, quality?: number }} [opt] -
 *   The part to take (default: all of it), the longest side (default 1568), and the output type and quality
 *   (default PNG; "image/webp" or "image/jpeg" use `quality`, default 0.85).
 * @returns {Promise<Blob>} The picture, shrunk if it was larger.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- used by panel.js and background.js (classic scripts)
async function kesherShrinkImage(src, opt = {}) {
  const sx = opt.x || 0;
  const sy = opt.y || 0;
  const sw = opt.w || src.width;
  const sh = opt.h || src.height;
  const size = kesherFitSize(sw, sh, opt.max);
  const c = new OffscreenCanvas(size.width, size.height);
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(src, sx, sy, sw, sh, 0, 0, size.width, size.height);
  const type = opt.type || "image/png";
  return c.convertToBlob(type === "image/png" ? { type } : { type, quality: opt.quality ?? 0.85 });
}
