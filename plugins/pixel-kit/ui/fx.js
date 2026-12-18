// Pixel effects for the pixel kit, as pure functions on image buffers (no canvas, no clock), so they run the same in a
// page, a worker or a node test. An image is `{ width, height, data }` with `data` RGBA bytes, the shape of a canvas
// ImageData. Every function returns a new image and leaves its input alone.
// Written for KesherAI (no third-party code). The ideas are the usual pixel-art ones: a one-pixel outline, an ordered
// (Bayer) dither to a fixed palette, and a hit flash.

/** The effects the demo offers, by name. */
export const FX = ["outline", "palette", "flash"];

/** A small 8-colour palette (warm darks to light), as [r, g, b]. */
export const PALETTE = [
  [26, 28, 44], [93, 39, 93], [177, 62, 83], [239, 125, 87],
  [255, 205, 117], [167, 240, 112], [56, 183, 100], [244, 244, 244],
];

// 4×4 Bayer matrix, values 0..15.
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * A new, empty (transparent) image.
 *
 * @param width - Width in pixels.
 * @param height - Height in pixels.
 * @returns The image.
 */
export function blank(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function copy(src) {
  return { width: src.width, height: src.height, data: new Uint8ClampedArray(src.data) };
}

/**
 * A one-pixel outline around every opaque pixel (the four neighbours), drawn only on transparent pixels.
 *
 * @param src - The image.
 * @param color - The outline colour as [r, g, b].
 * @param alphaCut - A pixel counts as opaque from this alpha (0..255).
 * @returns The outlined image.
 */
export function outline(src, color = [26, 28, 44], alphaCut = 128) {
  const { width: w, height: h, data: s } = src;
  const out = copy(src);
  const d = out.data;
  const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && s[(y * w + x) * 4 + 3] >= alphaCut;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (s[i + 3] >= alphaCut) continue;
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) {
        d[i] = color[0]; d[i + 1] = color[1]; d[i + 2] = color[2]; d[i + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * Every opaque pixel moved to the nearest colour of a palette, with a 4×4 ordered (Bayer) dither so gradients stay
 * readable. Ordered dither keeps a moving sprite from "crawling", unlike error diffusion.
 *
 * @param src - The image.
 * @param palette - The colours as [r, g, b].
 * @param strength - How far the dither pushes a colour (0 = no dither, 32 is a good start).
 * @returns The image in the palette.
 */
export function palette(src, palette = PALETTE, strength = 32) {
  const { width: w, height: h } = src;
  const out = copy(src);
  const d = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] === 0) continue;
      const bias = ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 - 0.5) * strength;
      const r = d[i] + bias, g = d[i + 1] + bias, b = d[i + 2] + bias;
      let best = 0, bestDist = Infinity;
      for (let p = 0; p < palette.length; p++) {
        const c = palette[p];
        const dr = r - c[0], dg = g - c[1], db = b - c[2];
        const dist = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
        if (dist < bestDist) { bestDist = dist; best = p; }
      }
      d[i] = palette[best][0]; d[i + 1] = palette[best][1]; d[i + 2] = palette[best][2];
    }
  }
  return out;
}

/**
 * A hit flash: every opaque pixel mixed toward one colour (white for a hit, red for damage).
 *
 * @param src - The image.
 * @param amount - 0 (none) to 1 (the full colour); a game fades it from 1 to 0 over ~100 ms.
 * @param color - The flash colour as [r, g, b].
 * @returns The flashed image.
 */
export function flash(src, amount, color = [255, 255, 255]) {
  const out = copy(src);
  const d = out.data;
  const t = Math.max(0, Math.min(1, amount));
  if (t === 0) return out;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    d[i] += (color[0] - d[i]) * t;
    d[i + 1] += (color[1] - d[i + 1]) * t;
    d[i + 2] += (color[2] - d[i + 2]) * t;
  }
  return out;
}
