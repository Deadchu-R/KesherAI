// Per-channel live view (Photoshop's Channels panel): show one channel of a picture as grey.
// Pure helpers, no page access, so they are tested on their own (packages/core/src/image-channel-view.test.ts).

/** The channels a picture can be viewed by, in panel order. */
export const CHANNELS = ["red", "green", "blue", "alpha", "luminance"];

/**
 * The channels a picture has: red, green, blue and luminance always, plus alpha only when
 * at least one pixel is not fully opaque (an opaque picture has nothing to show in alpha).
 * @param {Uint8ClampedArray} data RGBA pixel data, 4 bytes per pixel
 * @param {number} width picture width in pixels
 * @param {number} height picture height in pixels
 * @returns {string[]} channel names, in panel order
 */
export function listChannels(data, width, height) {
  checkData(data, width, height);
  const channels = ["red", "green", "blue", "luminance"];
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) {
      channels.splice(3, 0, "alpha");
      break;
    }
  }
  return channels;
}

/**
 * A new RGBA buffer showing only one channel as grey: every pixel becomes grey with the
 * channel's value (red, green, blue or alpha) or the pixel's luminance, and fully opaque.
 * The alpha channel is shown as grey on opaque, so a transparent pixel reads as black
 * instead of disappearing. The input buffer is not changed.
 * @param {Uint8ClampedArray} data RGBA pixel data, 4 bytes per pixel
 * @param {number} width picture width in pixels
 * @param {number} height picture height in pixels
 * @param {string} channel one of "red", "green", "blue", "alpha" or "luminance"
 * @returns {Uint8ClampedArray} a new buffer, same length as `data`
 */
export function channelView(data, width, height, channel) {
  checkData(data, width, height);
  if (!CHANNELS.includes(channel)) {
    throw new RangeError(`unknown channel: ${channel}`);
  }
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const value =
      channel === "red"
        ? data[i]
        : channel === "green"
          ? data[i + 1]
          : channel === "blue"
            ? data[i + 2]
            : channel === "alpha"
              ? data[i + 3]
              : Math.round(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
    out[i] = value;
    out[i + 1] = value;
    out[i + 2] = value;
    out[i + 3] = 255;
  }
  return out;
}

/**
 * @param {Uint8ClampedArray} data
 * @param {number} width
 * @param {number} height
 */
function checkData(data, width, height) {
  if (!(width > 0) || !(height > 0)) {
    throw new RangeError(`bad picture size: ${width}x${height}`);
  }
  if (data.length !== width * height * 4) {
    throw new RangeError(`expected ${width * height * 4} bytes, got ${data.length}`);
  }
}
