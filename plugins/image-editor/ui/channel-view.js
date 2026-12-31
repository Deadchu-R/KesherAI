// One colour channel of a picture, shown as grey (Photoshop's / Affinity's channel view): the live view shows
// only red, green, blue or alpha, so a channel can be checked on its own. Pure helper (no page access) so it is
// tested on its own (packages/core/src/image-channel-view.test.ts).

/** The channels a picture can be shown by, plus "all" for the picture as it is. */
export const CHANNELS = ["red", "green", "blue", "alpha", "all"];

/** The byte offset of each single channel inside one RGBA pixel. */
const CHANNEL_INDEX = { red: 0, green: 1, blue: 2, alpha: 3 };

/**
 * A copy of `pixels` (RGBA bytes, `width * height * 4` of them) showing only one channel as grey:
 * red, green, blue or alpha becomes the grey level of every pixel, with full alpha (255), so the view
 * stays opaque. "all" returns an unchanged copy. The input is never changed.
 * @param {Uint8ClampedArray | Uint8Array} pixels RGBA bytes, row by row
 * @param {number} width  pixels per row
 * @param {number} height number of rows
 * @param {string} channel "red", "green", "blue", "alpha" or "all"
 * @returns {Uint8ClampedArray} a new RGBA array of the same size
 */
export function channelView(pixels, width, height, channel) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`channelView: width and height must be positive integers, got ${width}x${height}`);
  }
  if (!pixels || pixels.length !== width * height * 4) {
    throw new Error(`channelView: expected ${width * height * 4} bytes for ${width}x${height}, got ${pixels ? pixels.length : pixels}`);
  }
  if (!CHANNELS.includes(channel)) {
    throw new Error(`channelView: unknown channel "${channel}" (expected red, green, blue, alpha or all)`);
  }
  const out = new Uint8ClampedArray(pixels.length);
  if (channel === "all") {
    out.set(pixels);
    return out;
  }
  const index = CHANNEL_INDEX[channel];
  for (let i = 0; i < pixels.length; i += 4) {
    const grey = pixels[i + index];
    out[i] = grey;
    out[i + 1] = grey;
    out[i + 2] = grey;
    out[i + 3] = 255;
  }
  return out;
}
