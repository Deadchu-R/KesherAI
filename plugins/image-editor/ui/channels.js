// Per-channel live view for the picture editor (like Photoshop's Channels panel): pure pixel helpers, no page access,
// tested on their own (packages/core/src/image-channels.test.ts). The source pixels are never changed.

/** The views on offer: the whole picture, one colour channel, or the alpha (transparency) channel. */
export const CHANNELS = ["rgb", "r", "g", "b", "a"];

const OFFSET = { r: 0, g: 1, b: 2, a: 3 };

/** Throws for a channel that is not in {@link CHANNELS}. */
function check(channel) {
  if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel: ${String(channel)}`);
}

/**
 * Writes the view of one pixel: `n` is the source index of the pixel's red byte, `m` the output index.
 * @param {Uint8ClampedArray} src RGBA source.
 * @param {Uint8ClampedArray} out RGBA destination.
 */
function put(src, out, n, m, channel, tint) {
  if (channel === "rgb") {
    out[m] = src[n]; out[m + 1] = src[n + 1]; out[m + 2] = src[n + 2]; out[m + 3] = src[n + 3];
    return;
  }
  const i = OFFSET[channel];
  const v = src[n + i];
  if (tint && channel !== "a") {
    out[m] = i === 0 ? v : 0;
    out[m + 1] = i === 1 ? v : 0;
    out[m + 2] = i === 2 ? v : 0;
  } else {
    out[m] = v; out[m + 1] = v; out[m + 2] = v;
  }
  out[m + 3] = 255;
}

/**
 * The pixels to show when the user views one channel. "rgb" is a copy; "r", "g", "b" show that channel as grey (or
 * as a red, green or blue tint when `o.tint` is true); "a" shows the alpha as grey. Every view except "rgb" is opaque.
 * @param {Uint8ClampedArray} src RGBA pixels, w*h*4 bytes (not changed).
 * @param {number} w Width in pixels.
 * @param {number} h Height in pixels.
 * @param {string} channel One of {@link CHANNELS}.
 * @param {{tint?: boolean}} [o] Options.
 * @returns {Uint8ClampedArray} A new RGBA array.
 */
export function channelView(src, w, h, channel, o = {}) {
  check(channel);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let n = 0; n < w * h * 4; n += 4) put(src, out, n, n, channel, !!o.tint);
  return out;
}

/**
 * The view of only a box of the picture, for tiled redraws. The box is cut to the picture.
 * @param {Uint8ClampedArray} src RGBA pixels of the whole picture (not changed).
 * @param {number} w Picture width.
 * @param {number} h Picture height.
 * @param {string} channel One of {@link CHANNELS}.
 * @param {{x: number, y: number, w: number, h: number, tint?: boolean}} box The area wanted; `tint` as in {@link channelView}.
 * @returns {{x: number, y: number, w: number, h: number, data: Uint8ClampedArray}} The cut box and its RGBA pixels (box.w*box.h*4 bytes).
 */
export function channelViewTile(src, w, h, channel, box) {
  check(channel);
  const x0 = Math.max(0, Math.floor(box.x)), y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(w, Math.ceil(box.x + box.w)), y1 = Math.min(h, Math.ceil(box.y + box.h));
  const tw = Math.max(0, x1 - x0), th = Math.max(0, y1 - y0);
  const data = new Uint8ClampedArray(tw * th * 4);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) put(src, data, ((y0 + y) * w + x0 + x) * 4, (y * tw + x) * 4, channel, !!box.tint);
  }
  return { x: x0, y: y0, w: tw, h: th, data };
}
