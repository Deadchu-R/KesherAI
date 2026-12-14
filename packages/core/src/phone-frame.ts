/**
 * Smaller live-scene frames for the phone (live scene view, S5). The engine gives a full-size PNG of its view (often
 * 1920 px or more, several hundred KB); polled a few times a second over the hub or a tunnel that is too much for a
 * phone's connection. Here the PC shrinks the frame to the width the client asked for (a phone viewport, ~960 px) and
 * writes it as a lower-quality JPEG (or WebP) before it is sent. The PC's own window keeps the full-size PNG.
 *
 * `sharp` (libvips, already a core dependency) does the work when it is installed: one native resize + encode, a few
 * milliseconds per frame. Without it, a small pure-JS path (PNG decode, box shrink, the built-in JPEG writer) keeps
 * the feature working, slower but with no new dependency.
 */
import { decodePng } from "./gif.js";
import { encodeJpeg } from "./jpeg.js";
import { shrinkRgba } from "./shot-store.js";
import { lazyImport } from "./lazy-deps.js";

/** The width a remote client gets when it asks for none (fits a phone's viewport at its pixel ratio). */
export const PHONE_FRAME_W = 960;
/** The narrowest and widest frame a client may ask for (a typo cannot ask for a huge or useless picture). */
export const FRAME_MIN_W = 160;
export const FRAME_MAX_W = 1920;
/** The JPEG/WebP quality of a phone frame: lower than a still picture, the view refreshes a few times a second. */
export const PHONE_FRAME_QUALITY = 70;

/** A picture format a phone frame can be written in. */
export type FrameFormat = "jpeg" | "webp";

/** The little of `sharp` used here (the real module fits; tests pass a fake). */
export interface SharpFrameLike {
  (input: Uint8Array): {
    resize(o: { width: number; height: number; fit: "inside"; withoutEnlargement: boolean }): {
      jpeg(o: { quality: number }): { toBuffer(): Promise<Uint8Array> };
      webp(o: { quality: number; effort: number }): { toBuffer(): Promise<Uint8Array> };
    };
  };
}

/** Loads `sharp`, or undefined when it is not installed. */
export type SharpFrameLoader = () => Promise<SharpFrameLike | undefined>;

let loaded: Promise<SharpFrameLike | undefined> | undefined;
const loadSharp: SharpFrameLoader = () => {
  loaded ??= lazyImport<typeof import("sharp")>("sharp", "Fast picture processing", "עיבוד תמונות מהיר").then((m) => m.default as unknown as SharpFrameLike).catch(() => undefined);
  return loaded;
};

/**
 * The frame size a request asks for: the client's `w` (clamped to {@link FRAME_MIN_W}..{@link FRAME_MAX_W}), or
 * {@link PHONE_FRAME_W} for a remote request that names none. A request from this computer that names no width keeps
 * the full-size frame.
 *
 * @param w - The `w` query value as sent (string, number or missing).
 * @param remote - Whether the request came through the hub, a tunnel or another device.
 * @returns The width to shrink to, or undefined to send the frame as it is.
 */
export function frameWidth(w: unknown, remote: boolean): number | undefined {
  const n = typeof w === "string" && /^\d{1,5}$/.test(w) ? Number(w) : typeof w === "number" && Number.isInteger(w) ? w : undefined;
  if (n === undefined) return remote ? PHONE_FRAME_W : undefined;
  return Math.min(FRAME_MAX_W, Math.max(FRAME_MIN_W, n));
}

/**
 * Shrinks an engine frame (PNG) to fit `width` × `width` (never enlarging) and writes it as a lighter JPEG or WebP.
 *
 * @param png - The engine's frame as PNG bytes.
 * @param o - `width` to fit in, `format` (default JPEG: the fastest to encode and decode on a phone), `quality` 1-100.
 * @param load - How to get `sharp` (tests pass a fake, or one that returns undefined for the pure-JS path).
 * @returns The new bytes and their MIME type. The pure-JS path always writes JPEG.
 * @throws When `sharp` is missing and the frame is not a PNG the built-in decoder reads.
 */
export async function phoneFrame(
  png: Uint8Array,
  o: { width: number; format?: FrameFormat; quality?: number },
  load: SharpFrameLoader = loadSharp,
): Promise<{ data: Buffer; mimeType: string; via: "sharp" | "js" }> {
  const quality = Math.min(100, Math.max(1, Math.round(o.quality ?? PHONE_FRAME_QUALITY)));
  const sharp = await load();
  if (sharp) {
    const sized = sharp(png).resize({ width: o.width, height: o.width, fit: "inside", withoutEnlargement: true });
    // WebP at effort 0: the cheapest encode libvips offers, still smaller than JPEG at the same quality.
    const out = o.format === "webp" ? await sized.webp({ quality, effort: 0 }).toBuffer() : await sized.jpeg({ quality }).toBuffer();
    return { data: Buffer.from(out), mimeType: o.format === "webp" ? "image/webp" : "image/jpeg", via: "sharp" };
  }
  const img = decodePng(png);
  // Fit the longer side, like sharp's "inside": shrinkRgba limits the width, so narrow it further for a tall frame.
  const maxW = img.height > img.width ? Math.max(1, Math.round((o.width * img.width) / img.height)) : o.width;
  return { data: encodeJpeg(shrinkRgba(img, maxW), quality), mimeType: "image/jpeg", via: "js" };
}
