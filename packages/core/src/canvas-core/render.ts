/**
 * Deterministic CPU reference renderer for the tiled canvas.
 *
 * Composites the layer tree into a single linear-sRGB rgba16float tile buffer.
 * No SIMD, no GPU, no randomness: identical inputs always produce identical outputs.
 */

import { TILE_SIZE, CHANNELS, FLOATS_PER_TILE, type TileId, type CowTileStore } from "./tile.ts";
import { compositePixel, type BlendMode } from "./blend.ts";
import { LayerTree, type LayerNode, type AdjustmentCurve } from "./layer.ts";

export interface RenderTarget {
  widthTiles: number;
  heightTiles: number;
  /** Output buffer: one Float32Array per tile, in row-major order. */
  tiles: Map<TileId, Float32Array>;
}

/** Create an empty render target sized to the canvas. */
export function createRenderTarget(widthTiles: number, heightTiles: number): RenderTarget {
  const tiles = new Map<TileId, Float32Array>();
  const total = widthTiles * heightTiles;
  for (let i = 0; i < total; i++) {
    tiles.set(i, new Float32Array(FLOATS_PER_TILE));
  }
  return { widthTiles, heightTiles, tiles };
}

/** Apply an adjustment LUT to a single channel value. */
function applyAdjustment(value: number, curve: AdjustmentCurve | undefined): number {
  if (!curve) return value;
  const idx = Math.max(0, Math.min(255, Math.round(value * 255)));
  return curve.lut[idx];
}

/** Composite one source tile onto a destination tile with blend mode, opacity and optional mask/adjustment. */
function compositeTile(
  dst: Float32Array,
  src: Readonly<Float32Array>,
  mode: BlendMode,
  opacity: number,
  mask: Readonly<Float32Array> | undefined,
  adjustment: AdjustmentCurve | undefined,
): void {
  for (let i = 0; i < FLOATS_PER_TILE; i += CHANNELS) {
    const px = i / CHANNELS;
    const maskA = mask ? mask[i + 3] : 1;
    const effectiveOpacity = opacity * maskA;
    if (effectiveOpacity <= 0) continue;

    const sr = applyAdjustment(src[i], adjustment);
    const sg = applyAdjustment(src[i + 1], adjustment);
    const sb = applyAdjustment(src[i + 2], adjustment);
    const sa = src[i + 3];

    const [or, og, ob, oa] = compositePixel(
      mode,
      dst[i], dst[i + 1], dst[i + 2], dst[i + 3],
      sr, sg, sb, sa,
      effectiveOpacity,
    );
    dst[i] = or;
    dst[i + 1] = og;
    dst[i + 2] = ob;
    dst[i + 3] = oa;
  }
}

/**
 * Render the full layer tree into the target.
 * Deterministic: iterates layers in paint order, composites each tile-by-tile.
 */
export function renderCanvas(
  store: CowTileStore,
  tree: LayerTree,
  rootId: number,
  target: RenderTarget,
): void {
  // Clear target.
  for (const [, tile] of target.tiles) tile.fill(0);

  // Collect layers in paint order.
  const layers: LayerNode[] = [];
  for (const layer of tree.paintOrder(rootId)) layers.push(layer);

  // For each layer, composite its tiles onto the target.
  for (const layer of layers) {
    if (!layer.tileMap || !layer.visible) continue;
    const bounds = layer.bounds;
    for (const [key, tileId] of layer.tileMap) {
      const [txStr, tyStr] = key.split(",");
      const tx = Number(txStr);
      const ty = Number(tyStr);
      if (bounds && (tx < bounds.tx || ty < bounds.ty || tx >= bounds.tx + bounds.tw || ty >= bounds.ty + bounds.th)) {
        continue;
      }
      const targetId = ty * target.widthTiles + tx;
      const dst = target.tiles.get(targetId);
      if (!dst) continue;
      const src = store.get(tileId);
      compositeTile(dst, src, layer.blendMode, layer.opacity, undefined, layer.adjustment);
    }
  }
}

/** Read back a single pixel from the rendered target (linear sRGB, 0–1). */
export function readPixel(
  target: RenderTarget,
  x: number,
  y: number,
): [number, number, number, number] | null {
  const tx = Math.floor(x / TILE_SIZE);
  const ty = Math.floor(y / TILE_SIZE);
  if (tx < 0 || ty < 0 || tx >= target.widthTiles || ty >= target.heightTiles) return null;
  const tile = target.tiles.get(ty * target.widthTiles + tx);
  if (!tile) return [0, 0, 0, 0];
  const lx = x - tx * TILE_SIZE;
  const ly = y - ty * TILE_SIZE;
  const i = (ly * TILE_SIZE + lx) * CHANNELS;
  return [tile[i], tile[i + 1], tile[i + 2], tile[i + 3]];
}