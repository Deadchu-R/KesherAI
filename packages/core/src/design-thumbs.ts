/**
 * Small pictures of the design proposals for the Designs canvas (2026-12-07: the canvas loaded every full-page PNG
 * of every board in sight, so with 176+ approved designs it barely opened). A thumbnail is the top of the PNG cropped
 * to the artboard frame's shape (`CANVAS_THUMB` in packages/shared design-canvas.ts) as WebP, made with `sharp` the
 * first time it is asked for and kept beside the PNG (`desktop.thumb.webp`), remade when the PNG is newer. Without
 * `sharp` (an unsupported platform) the caller sends the PNG instead, so nothing breaks.
 */
import { randomBytes } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { CANVAS_THUMB } from "@kesher/shared";
import { replaceFile } from "./replace-file.js";
import { lazyImport } from "./lazy-deps.js";

/** The little of `sharp` used here (the real module fits; tests pass a fake). */
export interface SharpThumbLike {
  (input: Uint8Array): {
    resize(o: { width: number; height: number; fit: "cover"; position: "top" }): { webp(o: { quality: number }): { toBuffer(): Promise<Buffer> } };
  };
}

/** Loads `sharp`, or undefined when it is not installed. */
export type SharpThumbLoader = () => Promise<SharpThumbLike | undefined>;

let loaded: Promise<SharpThumbLike | undefined> | undefined;
/** Loads the real `sharp` the first time a thumbnail is made (a failed load is not tried again). */
const loadSharp: SharpThumbLoader = () => {
  loaded ??= lazyImport<typeof import("sharp")>("sharp", "Fast picture processing", "עיבוד תמונות מהיר").then((m) => m.default as unknown as SharpThumbLike).catch(() => undefined);
  return loaded;
};

/** Writes a file through a temporary one, so a reader never sees half a picture. */
async function writeAtomic(file: string, data: Buffer): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data);
  await replaceFile(tmp, file);
}

/** WebP quality of the thumbnails (a small picture drawn small: 70 keeps text shapes without the weight). */
export const THUMB_QUALITY = 70;

/**
 * Makes one thumbnail from a rendered PNG.
 *
 * @param png - The full picture.
 * @param vp - Which frame it fills (phone or desktop).
 * @param load - How to get `sharp` (tests pass a fake).
 * @returns The WebP bytes, or undefined when `sharp` is not available.
 */
export async function makeDesignThumb(png: Uint8Array, vp: "desktop" | "phone", load: SharpThumbLoader = loadSharp): Promise<Buffer | undefined> {
  const sharp = await load();
  if (!sharp) return undefined;
  const { w, h } = CANVAS_THUMB[vp];
  return sharp(png).resize({ width: w, height: h, fit: "cover", position: "top" }).webp({ quality: THUMB_QUALITY }).toBuffer();
}

/**
 * The thumbnail of `pngPath`, kept at `thumbPath`: read when it is newer than the PNG, else made and saved.
 *
 * @param pngPath - The rendered PNG.
 * @param thumbPath - Where the WebP is kept.
 * @param vp - Which frame it fills.
 * @param load - How to get `sharp` (tests pass a fake).
 * @returns The WebP bytes; undefined when there is no PNG or no `sharp`.
 */
export async function cachedDesignThumb(pngPath: string, thumbPath: string, vp: "desktop" | "phone", load: SharpThumbLoader = loadSharp): Promise<Buffer | undefined> {
  const [src, kept] = await Promise.all([stat(pngPath).catch(() => undefined), stat(thumbPath).catch(() => undefined)]);
  if (!src) return undefined;
  if (kept && kept.mtimeMs >= src.mtimeMs) {
    const bytes = await readFile(thumbPath).catch(() => undefined);
    if (bytes?.length) return bytes;
  }
  const thumb = await makeDesignThumb(await readFile(pngPath), vp, load).catch(() => undefined);
  // Keeping it is a nicety: a failed write still answers with the picture just made.
  if (thumb) await writeAtomic(thumbPath, thumb).catch(() => undefined);
  return thumb;
}
