/**
 * Game-texture pixel tools on raw RGBA buffers (`Uint8ClampedArray` plus width and height): a seamless-tile maker,
 * a height-to-normal-map converter and an ORM (occlusion, roughness, metallic) packer. Pure functions, no
 * dependencies, tested on tiny fixtures; callers decode and encode the picture themselves.
 */

/** A single-channel (grayscale) picture, one byte per pixel. */
export interface GrayImage {
  /** One byte per pixel, row by row. */
  data: Uint8ClampedArray;
  /** Width in pixels. */
  width: number;
  /** Height in pixels. */
  height: number;
}

/** A grayscale input of `packOrm`: a picture with its own size, or a bare buffer that already has the target size. */
export type OrmInput = GrayImage | Uint8ClampedArray | undefined;

/** Which way the green channel of a normal map points: OpenGL (Unity, Godot, Blender) or DirectX (Unreal). */
export type NormalConvention = "opengl" | "directx";

function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/**
 * Makes a picture tile seamlessly (offset and cross-fade): each axis in turn is shifted by half its size so the old
 * edges meet in the middle, then the middle is faded back to the unshifted picture, which has no seam there.
 *
 * @param rgba - The source picture (RGBA, 4 bytes per pixel).
 * @param w - Width in pixels.
 * @param h - Height in pixels.
 * @param blend - Width of the cross-fade as a share of the size, 0 to 0.5 (default 0.25).
 * @returns A new RGBA array of the same size whose opposite edges continue into each other.
 */
export function makeSeamless(rgba: Uint8ClampedArray, w: number, h: number, blend = 0.25): Uint8ClampedArray {
  const b = Math.min(0.5, Math.max(0, Number.isFinite(blend) ? blend : 0.25));
  let src = new Uint8ClampedArray(rgba.subarray(0, w * h * 4));
  if (w < 2 || h < 2) return src;
  for (const axis of ["x", "y"] as const) {
    const n = axis === "x" ? w : h;
    const half = Math.floor(n / 2);
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = axis === "x" ? x : y;
        const m = b === 0 ? (p === half ? 1 : 0) : smooth(1 - Math.abs(p - half) / (b * n));
        const sx = axis === "x" ? (x + half) % w : x;
        const sy = axis === "y" ? (y + half) % h : y;
        const si = (sy * w + sx) * 4, oi = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) out[oi + c] = Math.round(src[si + c]! * (1 - m) + src[oi + c]! * m);
      }
    }
    src = out;
  }
  return src;
}

/**
 * Turns a height picture into a tangent-space normal map with a 3x3 Sobel filter on the luminance. Flat input gives
 * (128, 128, 255). Edges wrap round so a tiling height map gives a tiling normal map.
 *
 * @param rgba - The height picture (RGBA; luminance is the height, white is high).
 * @param w - Width in pixels.
 * @param h - Height in pixels.
 * @param strength - How steep the slopes look (default 1; 0 gives a flat map).
 * @param convention - `"opengl"` (green up, default) or `"directx"` (green flipped).
 * @returns A new RGBA array holding the normal map, alpha 255.
 */
export function sobelNormal(rgba: Uint8ClampedArray, w: number, h: number, strength = 1, convention: NormalConvention = "opengl"): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  if (w < 1 || h < 1) return out;
  const height = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) height[i] = (0.2126 * rgba[i * 4]! + 0.7152 * rgba[i * 4 + 1]! + 0.0722 * rgba[i * 4 + 2]!) / 255;
  const at = (x: number, y: number) => height[((y + h) % h) * w + ((x + w) % w)]!;
  const flip = convention === "directx" ? -1 : 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      // Image rows run down, OpenGL green runs up: a slope rising downwards tilts the normal up.
      const nx = -gx * strength, ny = gy * strength * flip, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const i = (y * w + x) * 4;
      out[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz / len * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Nearest-neighbour sample of a grayscale picture scaled to `w` x `h`. */
function grayAt(g: OrmInput, w: number, h: number, fill: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h);
  if (!g) return out.fill(fill);
  const img: GrayImage = g instanceof Uint8ClampedArray ? { data: g, width: w, height: h } : g;
  if (img.width < 1 || img.height < 1 || img.data.length < img.width * img.height) return out.fill(fill);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y + 0.5) * img.height / h));
    for (let x = 0; x < w; x++) out[y * w + x] = img.data[sy * img.width + Math.min(img.width - 1, Math.floor((x + 0.5) * img.width / w))]!;
  }
  return out;
}

/**
 * Packs three grayscale maps into one ORM texture: R = ambient occlusion, G = roughness, B = metallic. A map of a
 * different size is resized to `w` x `h` (nearest). A missing map is white for AO and roughness, black for metallic.
 *
 * @param ao - The occlusion map.
 * @param roughness - The roughness map.
 * @param metallic - The metallic map.
 * @param w - Output width in pixels.
 * @param h - Output height in pixels.
 * @returns A new RGBA array holding the packed texture, alpha 255.
 */
export function packOrm(ao: OrmInput, roughness: OrmInput, metallic: OrmInput, w: number, h: number): Uint8ClampedArray {
  const a = grayAt(ao, w, h, 255), r = grayAt(roughness, w, h, 255), m = grayAt(metallic, w, h, 0);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    out[i * 4] = a[i]!;
    out[i * 4 + 1] = r[i]!;
    out[i * 4 + 2] = m[i]!;
    out[i * 4 + 3] = 255;
  }
  return out;
}
