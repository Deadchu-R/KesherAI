// Sprite stacking ("fake 3D") for the pixel kit: a model is a pile of flat slices, bottom first; each slice is drawn
// turned by the same angle and lifted by a few pixels, so the pile reads as a 3D object that can turn freely, with no
// 3D engine. Pure functions on image buffers `{ width, height, data }` (RGBA, the shape of a canvas ImageData).
// Written for KesherAI (no third-party code).

import { blank } from "./fx.js";

/**
 * Cuts a horizontal strip of slices (the usual sprite-stack sheet, e.g. a MagicaVoxel slice export) into layers.
 *
 * @param sheet - The sheet image, slices side by side, the bottom slice on the left.
 * @param layerW - One slice's width in pixels.
 * @param layerH - One slice's height (defaults to the sheet's height).
 * @returns The layers, bottom first.
 */
export function sliceSheet(sheet, layerW, layerH = sheet.height) {
  const count = Math.floor(sheet.width / layerW);
  const layers = [];
  for (let k = 0; k < count; k++) {
    const layer = blank(layerW, layerH);
    for (let y = 0; y < layerH; y++) {
      const from = (y * sheet.width + k * layerW) * 4;
      layer.data.set(sheet.data.subarray(from, from + layerW * 4), y * layerW * 4);
    }
    layers.push(layer);
  }
  return layers;
}

/**
 * Builds layers from a voxel function: `color(x, y, z)` gives [r, g, b] for a filled voxel or null for air.
 *
 * @param size - Width and depth of every layer.
 * @param height - The number of layers.
 * @param color - The voxel function.
 * @returns The layers, bottom (z = 0) first.
 */
export function voxelLayers(size, height, color) {
  const layers = [];
  for (let z = 0; z < height; z++) {
    const layer = blank(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const c = color(x, y, z);
        if (!c) continue;
        const i = (y * size + x) * 4;
        layer.data[i] = c[0]; layer.data[i + 1] = c[1]; layer.data[i + 2] = c[2]; layer.data[i + 3] = 255;
      }
    }
    layers.push(layer);
  }
  return layers;
}

/**
 * The size of the image `renderStack` makes for these layers, so a game can place it (its feet are at the bottom
 * centre).
 *
 * @param layers - The layers (all the same size).
 * @param spacing - Pixels between two layers.
 * @param tilt - How flat the ground looks (1 = seen from straight above, 0.5 = a low camera).
 * @returns `{ width, height }`.
 */
export function stackSize(layers, spacing = 1, tilt = 1) {
  const { width: w, height: h } = layers[0];
  const diag = Math.ceil(Math.hypot(w, h)) + 2;
  return { width: diag, height: Math.ceil(diag * tilt) + (layers.length - 1) * spacing + 2 };
}

/**
 * Draws the stack turned by `angle` into a new image. Each destination pixel looks up its source pixel (nearest,
 * so the pixels stay crisp); a layer is drawn `spacing` times one pixel apart so a tall spacing has no gaps.
 *
 * @param layers - The layers, bottom first.
 * @param angle - The turn in radians.
 * @param spacing - Pixels between two layers (1 or 2 is usual).
 * @param tilt - How flat the ground looks (1 = from straight above, 0.5 = a low camera).
 * @returns The frame image (transparent around the model).
 */
export function renderStack(layers, angle, spacing = 1, tilt = 1) {
  const { width: lw, height: lh } = layers[0];
  const size = stackSize(layers, spacing, tilt);
  const out = blank(size.width, size.height);
  const d = out.data;
  const cx = size.width / 2, lcx = lw / 2, lcy = lh / 2;
  const cos = Math.cos(-angle), sin = Math.sin(-angle);
  const half = Math.ceil(Math.hypot(lw, lh) / 2) + 1;
  const groundY = size.height - 1 - Math.ceil(half * tilt);
  for (let k = 0; k < layers.length; k++) {
    const src = layers[k].data;
    for (let j = 0; j < spacing; j++) {
      const cy = groundY - k * spacing - j;
      const yTop = Math.max(0, Math.floor(cy - half * tilt)), yEnd = Math.min(size.height, Math.ceil(cy + half * tilt) + 1);
      for (let y = yTop; y < yEnd; y++) {
        const ry = (y + 0.5 - cy) / tilt;
        for (let x = 0; x < size.width; x++) {
          const rx = x + 0.5 - cx;
          const u = Math.floor(rx * cos - ry * sin + lcx), v = Math.floor(rx * sin + ry * cos + lcy);
          if (u < 0 || v < 0 || u >= lw || v >= lh) continue;
          const s = (v * lw + u) * 4;
          if (src[s + 3] === 0) continue;
          const o = (y * size.width + x) * 4;
          d[o] = src[s]; d[o + 1] = src[s + 1]; d[o + 2] = src[s + 2]; d[o + 3] = src[s + 3];
        }
      }
    }
  }
  return out;
}

/**
 * The demo model: a small cottage (16×16, 14 layers) with a door, windows and a gabled roof, as layers.
 *
 * @returns The layers, bottom first.
 */
export function cottage() {
  const wall = [222, 184, 135], dark = [150, 108, 72], roof = [177, 62, 83], roofEdge = [120, 40, 60];
  const glass = [120, 200, 240], door = [93, 60, 40], grass = [56, 183, 100];
  return voxelLayers(16, 14, (x, y, z) => {
    if (z === 0) return grass;
    if (z <= 7) {
      if (x < 2 || x > 13 || y < 2 || y > 13) return null;
      const edge = x === 2 || x === 13 || y === 2 || y === 13;
      if (!edge) return null;
      if (y === 13 && x >= 7 && x <= 8 && z <= 4) return door;
      if ((x === 2 || x === 13) && y >= 6 && y <= 9 && z >= 3 && z <= 5) return glass;
      if (y === 2 && x >= 5 && x <= 10 && z >= 3 && z <= 5) return glass;
      return (x === 2 || x === 13) && (y === 2 || y === 13) ? dark : wall;
    }
    const k = z - 8;
    if (y < 1 + k || y > 14 - k || x < 1 || x > 14) return null;
    return y === 1 + k || y === 14 - k ? roofEdge : roof;
  });
}
