/**
 * Small pictures for the public design site (2026-12-07, Roee: the canvas barely opened). The site canvas draws each
 * board as a full-page PNG (1280 px desktop, 390 px phone, often thousands of pixels tall); zoomed out, it now loads a
 * WebP at {@link SITE_THUMB_SCALE} of the size instead, and the PNG only once a board is drawn larger than that
 * (canvas-math.js `pictureFor`). Made with `sharp` (packages/core's dependency); a picture whose SHA-256 is the same as
 * in the last published site keeps that site's thumbnail. Without `sharp` the site has no thumbnails and the canvas
 * loads the PNGs as before.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SiteGroup, SiteImage } from "./publish-site.js";

/** A thumbnail's size against its picture (0.4: the 1280 px desktop picture becomes 512 px wide). */
export const SITE_THUMB_SCALE = 0.4;
/** WebP quality of the thumbnails. */
export const SITE_THUMB_QUALITY = 70;
/** How many thumbnails are made at once. */
const PARALLEL = 8;

/** The little of `sharp` used here (tests pass a fake). */
export interface SharpSiteLike {
  (input: Uint8Array): { resize(o: { width: number }): { webp(o: { quality: number }): { toBuffer(): Promise<Buffer> } } };
}

/**
 * Loads `sharp` from packages/core (the repository root has no copy of its own).
 * @param repo The repository root.
 * @returns sharp, or undefined when it is not installed.
 */
export async function loadSiteSharp(repo: string): Promise<SharpSiteLike | undefined> {
  try {
    const req = createRequire(join(repo, "packages/core/package.json"));
    const m = (await import(pathToFileURL(req.resolve("sharp")).href)) as { default?: unknown };
    return (m.default ?? m) as SharpSiteLike;
  } catch {
    return undefined;
  }
}

/**
 * The thumbnail's site path of a picture: `img/x.png` gives `thumb/x.webp`.
 * @param file The picture's site path.
 */
export function thumbPath(file: string): string {
  return `thumb/${file.replace(/^img\//, "").replace(/\.png$/i, "")}.webp`;
}

/**
 * Makes (or keeps from the last site) every picture's thumbnail and records it on the picture (`thumb`).
 * @param groups The site's categories (pictures already copied into `siteDir` with their `sha256`).
 * @param siteDir The site being built.
 * @param sharp The loaded `sharp`, or undefined (then nothing is made).
 * @param prev The last site's folder and its pictures by path (`file` to its `sha256` and `thumb`).
 * @returns How many thumbnails were made and kept.
 */
export async function buildThumbs(
  groups: SiteGroup[],
  siteDir: string,
  sharp: SharpSiteLike | undefined,
  prev?: { dir: string; images: Map<string, Pick<SiteImage, "sha256" | "thumb">> },
): Promise<{ made: number; kept: number }> {
  if (!sharp) return { made: 0, kept: 0 };
  await mkdir(join(siteDir, "thumb"), { recursive: true });
  const all = groups.flatMap((g) => g.boards.flatMap((b) => b.images));
  let made = 0, kept = 0, next = 0;
  const one = async (i: SiteImage): Promise<void> => {
    const rel = thumbPath(i.file);
    const out = join(siteDir, rel);
    const old = prev?.images.get(i.file);
    if (prev && old?.thumb === rel && old.sha256 && old.sha256 === i.sha256 && existsSync(join(prev.dir, rel))) {
      await copyFile(join(prev.dir, rel), out);
      i.thumb = rel;
      kept++;
      return;
    }
    const width = Math.max(1, Math.round((i.width ?? (i.viewport === "phone" ? 390 : 1280)) * SITE_THUMB_SCALE));
    try {
      const webp = await sharp(await readFile(join(siteDir, i.file))).resize({ width }).webp({ quality: SITE_THUMB_QUALITY }).toBuffer();
      await writeFile(out, webp);
      i.thumb = rel;
      made++;
    } catch {
      // A picture sharp cannot read keeps no thumbnail: the canvas loads its PNG.
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < all.length) await one(all[next++]!);
  }));
  return { made, kept };
}
