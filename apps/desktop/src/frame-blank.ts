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

/** The brightest a channel may be (0-255) for a flat picture to count as black. */
const DARK_MAX = 16;

/**
 * Whether a raw bitmap is one flat, near-black colour: a monitor that is asleep or off, or a locked computer (its
 * sign-in screen cannot be captured). Remote control shows "wake the screen" then (docs/REMOTE_CAPTURE.md).
 *
 * @param bitmap - 4 bytes a pixel (BGRA or RGBA; alpha is not read).
 * @param width - The bitmap's width in pixels.
 * @param height - The bitmap's height in pixels.
 * @returns False for an empty bitmap (nothing is known about it).
 */
export function isDarkBitmap(bitmap: Uint8Array, width: number, height: number): boolean {
  if (width <= 0 || height <= 0 || bitmap.length < width * height * 4) return false;
  return bitmap[0]! <= DARK_MAX && bitmap[1]! <= DARK_MAX && bitmap[2]! <= DARK_MAX && isBlankBitmap(bitmap, width, height);
}

/**
 * The last raw picture of the tab the phone watches, so an unchanged page is not encoded again (scan 29.11: the pane
 * encoded a JPEG every 100 ms even when nothing changed, and the core dropped it after encoding). The bitmaps are
 * compared whole with `Buffer.equals` (a memcmp: about a millisecond for a phone-sized frame, far less than a JPEG
 * encode), so a blinking caret or one changed pixel still counts as a change.
 */
export class FrameMemo {
  private last?: { id: number; width: number; height: number; bitmap: Buffer; blank: boolean };

  /**
   * Whether this bitmap is the same picture as the last one of the same tab at the same size; it is kept either way.
   *
   * @param id - The tab.
   * @param width - The bitmap's width in pixels.
   * @param height - The bitmap's height in pixels.
   * @param bitmap - The raw bitmap (`NativeImage.toBitmap()`).
   * @returns `same`, and whether the picture is one flat colour (worked out only when it changed).
   */
  check(id: number, width: number, height: number, bitmap: Buffer): { same: boolean; blank: boolean } {
    const l = this.last;
    if (l && l.id === id && l.width === width && l.height === height && l.bitmap.equals(bitmap)) return { same: true, blank: l.blank };
    const blank = isBlankBitmap(bitmap, width, height);
    this.last = { id, width, height, bitmap, blank };
    return { same: false, blank };
  }

  /** Forgets the last picture (the phone left, or a keyframe is due). */
  clear(): void {
    this.last = undefined;
  }
}
