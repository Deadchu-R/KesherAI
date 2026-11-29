/**
 * Blank-picture check for the phone's live view of the browser pane (remote browser). A tab that is not painted (a
 * hidden or off-screen window, a page still loading, about:blank) captures as one flat colour, usually white; the
 * phone then shows "the page is empty — reload" with a Reload button instead of a white screen.
 */

/** How far (0-255 per channel) a sampled pixel may be from the first one and still count as the same colour. */
const TOLERANCE = 6;

/**
 * Whether a raw bitmap is one flat colour, from a grid of about 24 × 24 sampled pixels (cheap: a few hundred reads
 * on a frame of any size).
 *
 * @param bitmap - 4 bytes a pixel (Electron's `NativeImage.toBitmap()`, BGRA; the channel order does not matter).
 * @param width - The bitmap's width in pixels.
 * @param height - The bitmap's height in pixels.
 * @returns True when every sample matches the first; also true for an empty bitmap.
 */
export function isBlankBitmap(bitmap: Uint8Array, width: number, height: number): boolean {
  if (width <= 0 || height <= 0 || bitmap.length < width * height * 4) return true;
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));
  const r = bitmap[0]!;
  const g = bitmap[1]!;
  const b = bitmap[2]!;
  for (let y = Math.floor(stepY / 2); y < height; y += stepY) {
    for (let x = Math.floor(stepX / 2); x < width; x += stepX) {
      const i = (y * width + x) * 4;
      if (Math.abs(bitmap[i]! - r) > TOLERANCE || Math.abs(bitmap[i + 1]! - g) > TOLERANCE || Math.abs(bitmap[i + 2]! - b) > TOLERANCE) return false;
    }
  }
  return true;
}
