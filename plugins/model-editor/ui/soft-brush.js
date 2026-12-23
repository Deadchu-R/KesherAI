// The 3D editor's soft brush (3ds Max's Soft Selection, Substance Painter's brush hardness) as pure logic: each pixel
// under a stroke has a weight from 1 in the brush's core down to 0 at its rim, and takes that much of the colour. The
// weight kept is the most the stroke ever gave it, so going over a pixel again in one stroke does not harden the edge.
// The tests (packages/core/src/soft-brush.test.ts) run this same file.

/** The weight at `dist` from the brush's middle: 1 up to the core (radius × (1 - softness)), then smoothly to 0 at the radius. */
export function weightAt(dist, radius, softness) {
  if (!(radius > 0) || dist >= radius) return 0;
  const core = radius * (1 - Math.min(1, Math.max(0, softness)));
  if (dist <= core) return 1;
  const u = (radius - dist) / (radius - core);
  return u * u * (3 - 2 * u);
}

/**
 * Adds the stroke from (x0, y0) to (x1, y1) into the weights of a w × h picture (a single dab when the two are the same).
 *
 * @returns The box of pixels it may have changed, or null when it misses the picture.
 */
export function stamp(mask, w, h, x0, y0, x1, y1, radius, softness) {
  const left = Math.max(0, Math.floor(Math.min(x0, x1) - radius)), top = Math.max(0, Math.floor(Math.min(y0, y1) - radius));
  const right = Math.min(w, Math.ceil(Math.max(x0, x1) + radius)), bottom = Math.min(h, Math.ceil(Math.max(y0, y1) + radius));
  if (!(right > left && bottom > top)) return null;
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const px = x + 0.5 - x0, py = y + 0.5 - y0;
    const t = l2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / l2)) : 0;
    const a = weightAt(Math.hypot(px - t * dx, py - t * dy), radius, softness), i = y * w + x;
    if (a > mask[i]) mask[i] = a;
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The box's RGBA pixels: the picture before the stroke (`base`, the whole w-wide picture) with `rgb` over it by the weights. */
export function blend(base, mask, w, box, rgb) {
  const out = new Uint8ClampedArray(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) {
    const i = (box.y + y) * w + box.x + x, j = (y * box.w + x) * 4, a = mask[i], under = base[i * 4 + 3] / 255;
    const alpha = a + under * (1 - a);
    for (let c = 0; c < 3; c++) out[j + c] = alpha ? (rgb[c] * a + base[i * 4 + c] * under * (1 - a)) / alpha : 0;
    out[j + 3] = alpha * 255;
  }
  return out;
}
