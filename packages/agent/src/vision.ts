/**
 * Pictures sent to vision models: an auto-resizer and a crop/zoom tool (research: "System overhaul: how RustyFiles
 * made Windows file browsing ~1000x faster", 15.12).
 *
 * - Outgoing pictures shrink so their long side is at most {@link VISION_LONG_SIDE} px (1568, the size vision APIs
 *   scale to anyway), or {@link VISION_LONG_SIDE_HIGH} px (2576) when the model asks for detail. Resizing uses
 *   Lanczos through the optional `sharp`; without it the picture goes as it is.
 * - The pictures kept in the conversation are capped at {@link HISTORY_IMAGE_CAP} (25 MiB): the oldest drop first.
 * - `zoom_image` crops a region from the full-resolution original on disk (never from the shrunk copy the model saw)
 *   and sends it with the same Lanczos fit, so small text and details stay readable.
 */
import { readFile, stat } from "node:fs/promises";
import type { AgentTool } from "./tools.js";
import { displayPath, resolveForTool } from "./workspace.js";
import { optionalImport } from "./optional.js";

/** The long side outgoing pictures are shrunk to by default. */
export const VISION_LONG_SIDE = 1568;
/** The long side when the model asks for detail (`detail: "high"`). */
export const VISION_LONG_SIDE_HIGH = 2576;
/** The most picture data (base64 characters) kept in a conversation's history: 25 MiB. */
export const HISTORY_IMAGE_CAP = 25 * 1024 * 1024;
/** The largest original file read from disk (it is shrunk before sending). */
export const MAX_ORIGINAL_BYTES = 64 * 1024 * 1024;

/** A picture as it goes to the model. */
export interface VisionImage {
  mimeType: string;
  data: string;
}

/** The little of `sharp` used here (the real module fits; tests pass a fake). */
export interface VisionSharp {
  (input: Uint8Array, options?: { limitInputPixels?: number | false }): VisionPipeline;
}

/** One `sharp` pipeline. */
export interface VisionPipeline {
  metadata(): Promise<{ width?: number; height?: number; orientation?: number }>;
  rotate(): VisionPipeline;
  extract(o: { left: number; top: number; width: number; height: number }): VisionPipeline;
  resize(o: { width: number; height: number; fit: "fill"; kernel: "lanczos3" }): VisionPipeline;
  png(): VisionPipeline;
  jpeg(o: { quality: number }): VisionPipeline;
  toBuffer(): Promise<Uint8Array>;
}

/** Loads `sharp`, or undefined when it is not installed. */
export type VisionSharpLoader = () => Promise<VisionSharp | undefined>;

let loaded: Promise<VisionSharp | undefined> | undefined;
const loadSharp: VisionSharpLoader = () => {
  loaded ??= optionalImport<{ default: VisionSharp }>("sharp", "Fast picture processing", "עיבוד תמונות מהיר").then((m) => m.default).catch(() => undefined);
  return loaded;
};

/**
 * The size a picture is sent at: the long side at most `max`, the shape kept, never enlarged.
 *
 * @param width - The picture's width.
 * @param height - The picture's height.
 * @param max - The longest side allowed.
 * @returns The new size and whether it changed.
 */
export function fitVisionSize(width: number, height: number, max = VISION_LONG_SIDE): { width: number; height: number; scaled: boolean } {
  const w = Number.isFinite(width) && width >= 1 ? Math.round(width) : 1;
  const h = Number.isFinite(height) && height >= 1 ? Math.round(height) : 1;
  const long = Math.max(w, h);
  if (long <= max) return { width: w, height: h, scaled: false };
  const k = max / long;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), scaled: true };
}

/**
 * The long side for a `detail` value the model sent.
 *
 * @param detail - "high" for {@link VISION_LONG_SIDE_HIGH}; anything else for {@link VISION_LONG_SIDE}.
 * @returns The long side in pixels.
 */
export function visionLongSide(detail: unknown): number {
  return detail === "high" ? VISION_LONG_SIDE_HIGH : VISION_LONG_SIDE;
}

/**
 * Crops (optionally) and shrinks a picture for a vision model with a Lanczos filter.
 *
 * @param data - The original bytes.
 * @param mimeType - The original type.
 * @param o - `max`: the long side; `rect`: a region in the original's pixels (after EXIF rotation).
 * @param load - How to get `sharp` (tests pass a fake).
 * @returns The picture to send with its sizes, or undefined when `sharp` is not available.
 * @throws When the region is outside the picture.
 */
export async function fitForVision(
  data: Uint8Array,
  mimeType: string,
  o: { max?: number; rect?: { x: number; y: number; width: number; height: number } } = {},
  load: VisionSharpLoader = loadSharp,
): Promise<{ image: VisionImage; original: { width: number; height: number }; width: number; height: number; scaled: boolean } | undefined> {
  const sharp = await load();
  if (!sharp) return undefined;
  const meta = await sharp(data, { limitInputPixels: false }).metadata();
  // EXIF orientations 5-8 swap the sides once rotated upright.
  const swap = (meta.orientation ?? 1) >= 5;
  const original = { width: (swap ? meta.height : meta.width) ?? 1, height: (swap ? meta.width : meta.height) ?? 1 };
  const r = o.rect ?? { x: 0, y: 0, ...original };
  if (r.x < 0 || r.y < 0 || r.width < 1 || r.height < 1 || r.x + r.width > original.width || r.y + r.height > original.height) {
    throw new Error(`The area goes outside the picture (${original.width} x ${original.height}).`);
  }
  const fit = fitVisionSize(r.width, r.height, o.max ?? VISION_LONG_SIDE);
  const cropped = o.rect !== undefined && (r.x > 0 || r.y > 0 || r.width < original.width || r.height < original.height);
  if (!fit.scaled && !cropped && (meta.orientation ?? 1) === 1) {
    return { image: { mimeType, data: Buffer.from(data).toString("base64") }, original, width: fit.width, height: fit.height, scaled: false };
  }
  let p = sharp(data, { limitInputPixels: false }).rotate();
  if (cropped) p = p.extract({ left: r.x, top: r.y, width: r.width, height: r.height });
  if (fit.scaled) p = p.resize({ width: fit.width, height: fit.height, fit: "fill", kernel: "lanczos3" });
  // Photos stay JPEG (small); screenshots, drawings and transparent pictures stay lossless PNG.
  const jpeg = mimeType === "image/jpeg";
  const out = await (jpeg ? p.jpeg({ quality: 88 }) : p.png()).toBuffer();
  return { image: { mimeType: jpeg ? "image/jpeg" : "image/png", data: Buffer.from(out).toString("base64") }, original, width: fit.width, height: fit.height, scaled: fit.scaled };
}

/**
 * Keeps the pictures in a conversation under a size cap: walks from the newest message back and removes the pictures
 * of older messages once the total would pass `cap`. The newest message's pictures always stay.
 *
 * @param messages - The conversation (changed in place).
 * @param cap - The most base64 characters of pictures to keep.
 * @returns How many pictures were removed.
 */
export function capHistoryImages(messages: Array<{ images?: VisionImage[] }>, cap = HISTORY_IMAGE_CAP): number {
  let total = 0;
  let removed = 0;
  let newest = true;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (!m.images?.length) continue;
    const size = m.images.reduce((n, im) => n + im.data.length, 0);
    if (newest || total + size <= cap) {
      total += size;
      newest = false;
      continue;
    }
    removed += m.images.length;
    delete m.images;
  }
  return removed;
}

/** Pictures the model can look at (formats the vision APIs take). */
export const PICTURE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/**
 * Reads a picture file for a vision tool: resolves the path, checks the type and size.
 *
 * @param given - The path the model sent.
 * @param ctx - The tool context.
 * @returns The bytes, type, resolved path and the path to show.
 */
export async function readPicture(given: string, ctx: Parameters<AgentTool["run"]>[1]): Promise<{ data: Buffer; mimeType: string; path: string; shown: string; size: number }> {
  const clean = given.replace(/^\[?\s*(Attached|מצורף)\s*:\s*/i, "").replace(/\]\s*$/, "").trim();
  const path = await resolveForTool(ctx.workspace, ctx.extraRoots ?? [], clean);
  const mimeType = PICTURE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
  if (!mimeType) throw new Error("Not a picture (PNG, JPG, WebP or GIF).");
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`${clean} does not exist.`);
  if (info.size > MAX_ORIGINAL_BYTES) throw new Error("The picture is larger than 64 MB.");
  return { data: await readFile(path), mimeType, path, shown: ctx.workspace ? displayPath(ctx.workspace, path) : path, size: info.size };
}

const whole = (input: Record<string, unknown>, key: string): number => {
  const v = input[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Give ${key} as a pixel number.`);
  return Math.round(v);
};

/**
 * Zooms into a picture: crops a region from the full-resolution original on disk and sends it resized with Lanczos
 * (up to {@link VISION_LONG_SIDE} px, or {@link VISION_LONG_SIDE_HIGH} with `detail: "high"`).
 */
export const zoomImageTool: AgentTool = {
  risk: "read",
  spec: {
    name: "zoom_image",
    description:
      "Zoom into part of a picture file to read small text or see details. The crop is cut from the full-resolution original (not the smaller copy view_image showed), so give x, y, width, height in the ORIGINAL's pixels (view_image reports the original size).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The picture's path (as attached, or relative to the project)." },
        x: { type: "number", description: "Left edge of the area, in the original's pixels." },
        y: { type: "number", description: "Top edge of the area, in the original's pixels." },
        width: { type: "number", description: "Width of the area, in the original's pixels." },
        height: { type: "number", description: "Height of the area, in the original's pixels." },
        detail: { type: "string", enum: ["standard", "high"], description: "\"high\" sends up to 2576 px instead of 1568 px." },
      },
      required: ["path", "x", "y", "width", "height"],
    },
  },
  async run(input, ctx) {
    const pic = await readPicture(typeof input.path === "string" ? input.path : "", ctx);
    const rect = { x: whole(input, "x"), y: whole(input, "y"), width: whole(input, "width"), height: whole(input, "height") };
    const fit = await fitForVision(pic.data, pic.mimeType, { max: visionLongSide(input.detail), rect });
    if (!fit) throw new Error("Zooming needs the optional picture part (sharp). Use view_image to see the whole picture.");
    return {
      output: `Zoomed into ${pic.shown}: area ${rect.x},${rect.y} ${rect.width} x ${rect.height} of ${fit.original.width} x ${fit.original.height}, sent at ${fit.width} x ${fit.height} (Lanczos).`,
      images: [fit.image],
    };
  },
};
