// Message protocol for running a picture effect in a Web Worker (off the main thread), so a big picture does not
// freeze the editor while it is worked on. Pure helpers only: no Worker is created here and nothing is wired up.
// The editor sends a job message (buildJobMessage) and the worker answers with one result message per band;
// splitBands cuts a picture into row bands for several jobs and joinBands puts the returned bands back together.
//
// A job message is `{ type: "job", id, effect, params, width, height, y0, y1, pixels }`: the effect runs on the
// rows y0..y1 (the whole picture when y0 is 0 and y1 is the height) and `pixels` holds exactly those rows
// (width * (y1 - y0) * 4 bytes, RGBA). A result message is `{ type: "result", id, y0, y1, pixels }` with the
// worked rows. `id` ties a result to the job that asked for it, so a late answer from an older job is ignored.

import { FX_KINDS } from "./effects.js";

/** The `type` of a message sent to the worker. */
export const JOB_MESSAGE_TYPE = "job";
/** The `type` of a message the worker sends back. */
export const RESULT_MESSAGE_TYPE = "result";

/** The fields a job message may carry; anything else makes it not well formed. */
const JOB_FIELDS = ["type", "id", "effect", "params", "width", "height", "y0", "y1", "pixels"];

/**
 * Whether `v` is a plain object (not an array, not null).
 * @param {unknown} v
 * @returns {boolean}
 */
const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Whether `v` is a positive integer (a width or a height).
 * @param {unknown} v
 * @returns {boolean}
 */
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

/**
 * Whether `v` is a non-empty string or a finite number (a job id).
 * @param {unknown} v
 * @returns {boolean}
 */
const isJobId = (v) => (typeof v === "string" && v.length > 0) || (typeof v === "number" && Number.isFinite(v));

/**
 * Whether a job message is well formed: only known fields, a known effect, a plain-object params, positive
 * integer width and height, a band `0 <= y0 < y1 <= height`, and an RGBA pixel buffer of exactly
 * `width * (y1 - y0) * 4` bytes.
 * @param {unknown} msg whatever was received
 * @returns {boolean}
 */
export function isWellFormedJobMessage(msg) {
  if (!isPlainObject(msg) || msg.type !== JOB_MESSAGE_TYPE) return false;
  if (Object.keys(msg).some((k) => !JOB_FIELDS.includes(k))) return false;
  if (!isJobId(msg.id) || !FX_KINDS.includes(msg.effect) || !isPlainObject(msg.params)) return false;
  if (!isPositiveInt(msg.width) || !isPositiveInt(msg.height)) return false;
  if (!Number.isInteger(msg.y0) || !Number.isInteger(msg.y1) || msg.y0 < 0 || msg.y0 >= msg.y1 || msg.y1 > msg.height) return false;
  if (!(msg.pixels instanceof Uint8ClampedArray)) return false;
  return msg.pixels.length === msg.width * (msg.y1 - msg.y0) * 4;
}

/**
 * Builds a job message from its parts, or null when the parts do not make a well formed message.
 * The band defaults to the whole picture. The returned `transferables` holds the pixel buffer when it can be
 * transferred without a copy (the whole buffer, no offset); otherwise it is empty and the worker gets a copy.
 * @param {{ id: string|number, effect: string, params: Record<string, unknown>, width: number, height: number,
 *   y0?: number, y1?: number, pixels: Uint8ClampedArray }} job
 * @returns {{ message: object, transferables: ArrayBuffer[] } | null}
 */
export function buildJobMessage(job) {
  if (!isPlainObject(job)) return null;
  const message = {
    type: JOB_MESSAGE_TYPE,
    id: job.id,
    effect: job.effect,
    params: job.params,
    width: job.width,
    height: job.height,
    y0: job.y0 ?? 0,
    y1: job.y1 ?? job.height,
    pixels: job.pixels,
  };
  if (!isWellFormedJobMessage(message)) return null;
  const transferables = job.pixels.byteOffset === 0 && job.pixels.byteLength === job.pixels.buffer.byteLength
    ? [job.pixels.buffer]
    : [];
  return { message, transferables };
}

/**
 * Splits a picture into row bands of at most `bandHeight` rows, for several jobs. Each band is
 * `{ y0, y1, width, height, pixels }` with a copy of its rows, so the bands can be sent (and transferred)
 * independently. A `bandHeight` that is not a positive integer means one band for the whole picture.
 * @param {Uint8ClampedArray} pixels the whole picture, RGBA, `width * height * 4` bytes
 * @param {number} width
 * @param {number} height
 * @param {number} bandHeight the most rows in one band
 * @returns {Array<{ y0: number, y1: number, width: number, height: number, pixels: Uint8ClampedArray }>}
 */
export function splitBands(pixels, width, height, bandHeight) {
  if (!(pixels instanceof Uint8ClampedArray) || !isPositiveInt(width) || !isPositiveInt(height)) return [];
  if (pixels.length !== width * height * 4) return [];
  const step = Number.isInteger(bandHeight) && bandHeight > 0 ? Math.min(bandHeight, height) : height;
  const bands = [];
  for (let y0 = 0; y0 < height; y0 += step) {
    const y1 = Math.min(y0 + step, height);
    const start = y0 * width * 4;
    bands.push({
      y0,
      y1,
      width,
      height: y1 - y0,
      pixels: Uint8ClampedArray.from(pixels.subarray(start, y1 * width * 4)),
    });
  }
  return bands;
}

/**
 * Whether a result message is well formed for a picture of `width` wide: known fields, a job id, a band
 * `0 <= y0 < y1`, and an RGBA pixel buffer of exactly `width * (y1 - y0) * 4` bytes.
 * @param {unknown} msg whatever was received
 * @param {number} width
 * @returns {boolean}
 */
function isWellFormedResult(msg, width) {
  if (!isPlainObject(msg) || msg.type !== RESULT_MESSAGE_TYPE) return false;
  if (!isJobId(msg.id) || !Number.isInteger(msg.y0) || !Number.isInteger(msg.y1) || msg.y0 < 0 || msg.y0 >= msg.y1) return false;
  if (!(msg.pixels instanceof Uint8ClampedArray)) return false;
  return msg.pixels.length === width * (msg.y1 - msg.y0) * 4;
}

/**
 * Joins the result bands of one job back into a single picture buffer, in row order. Bands with a stale
 * `id` (from an older job) are ignored, as are malformed ones. Returns null when the bands do not cover
 * every row exactly once (a gap, an overlap, or a band past the picture's height), so a half-finished
 * job is never shown as done.
 * @param {number} width the picture's width
 * @param {number} height the picture's height
 * @param {Array<unknown>} bands result messages, in any order
 * @param {string|number} id the job id to keep
 * @returns {Uint8ClampedArray | null} the joined picture, or null when the bands do not cover it exactly
 */
export function joinBands(width, height, bands, id) {
  if (!isPositiveInt(width) || !isPositiveInt(height) || !Array.isArray(bands)) return null;
  const kept = bands.filter((b) => isWellFormedResult(b, width) && b.id === id && b.y1 <= height);
  kept.sort((a, b) => a.y0 - b.y0);
  const out = new Uint8ClampedArray(width * height * 4);
  let next = 0;
  for (const band of kept) {
    if (band.y0 !== next) return null; // a gap or an overlap
    out.set(band.pixels, band.y0 * width * 4);
    next = band.y1;
  }
  return next === height ? out : null;
}
