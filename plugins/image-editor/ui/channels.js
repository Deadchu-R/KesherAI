// Per-channel view of a picture for the picture editor (like Photoshop's Channels panel): pure pixel code, no page
// access, tested on its own (packages/core/src/image-channels.test.ts). Nothing here changes the input; every function
// reads RGBA bytes (`Uint8ClampedArray`, w*h*4) and returns a new result.

/** The views, in the order of the list: the whole picture, one colour channel, alpha, or brightness. */
export const CHANNELS = ["rgb", "r", "g", "b", "a", "luma"];

/** Pixels handled per step, so a picture up to 8192x8192 is walked in blocks of about a million pixels. */
const CHUNK = 1 << 20;

/** Brightness of one pixel by Rec. 709 weights, rounded to 0..255. */
function lumaOf(r, g, b) {
  return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
}

/** The grey level a pixel shows for a channel (`channel` must not be "rgb"). */
function levelOf(data, i, channel) {
  switch (channel) {
    case "r": return data[i];
    case "g": return data[i + 1];
    case "b": return data[i + 2];
    case "a": return data[i + 3];
    default: return lumaOf(data[i], data[i + 1], data[i + 2]);
  }
}

/** Throws when the channel is unknown or the data is too short for w*h pixels. */
function check(data, w, h, channel) {
  if (!CHANNELS.includes(channel)) throw new Error(`unknown channel: ${channel}`);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 0 || h < 0) throw new Error("bad picture size");
  if (!data || data.length < w * h * 4) throw new Error("picture data is shorter than w*h*4");
}

/**
 * One channel of a picture as grey, in a new array of the same size. "r", "g", "b" and "a" show that channel (alpha
 * shown as grey, not as see-through), "luma" shows brightness (Rec. 709 weights). The grey pictures are fully opaque.
 * "rgb" returns an unchanged copy, alpha included.
 */
export function channelView(data, w, h, channel) {
  check(data, w, h, channel);
  const n = w * h;
  if (channel === "rgb") return Uint8ClampedArray.from(data.subarray(0, n * 4));
  const out = new Uint8ClampedArray(n * 4);
  for (let start = 0; start < n; start += CHUNK) {
    const end = Math.min(n, start + CHUNK);
    for (let p = start; p < end; p++) {
      const i = p * 4;
      const v = levelOf(data, i, channel);
      out[i] = v;
      out[i + 1] = v;
      out[i + 2] = v;
      out[i + 3] = 255;
    }
  }
  return out;
}

/**
 * Numbers for one channel: `min`, `max`, `mean` (of the 0..255 levels) and `histogram` (256 counts, index = level).
 * "rgb" counts brightness (luma), as the grey view of the whole picture. An empty picture gives min 0, max 0, mean 0.
 */
export function channelStats(data, w, h, channel) {
  check(data, w, h, channel);
  const n = w * h;
  const histogram = new Array(256).fill(0);
  const which = channel === "rgb" ? "luma" : channel;
  let min = 255, max = 0, sum = 0;
  for (let start = 0; start < n; start += CHUNK) {
    const end = Math.min(n, start + CHUNK);
    for (let p = start; p < end; p++) {
      const v = levelOf(data, p * 4, which);
      histogram[v]++;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
  }
  if (n === 0) return { min: 0, max: 0, mean: 0, histogram };
  return { min, max, mean: sum / n, histogram };
}
