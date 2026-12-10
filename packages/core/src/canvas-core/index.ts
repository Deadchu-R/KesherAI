/**
 * Canvas core: linear-sRGB rgba16float tiled pixel storage with layers, masks,
 * blend modes, tile-scoped undo and a deterministic CPU reference renderer.
 *
 * This is a portable, dependency-free implementation suitable for use as a
 * reference backend or fallback when GPU acceleration is unavailable.
 */

export { TILE_SIZE, CHANNELS, PIXELS_PER_TILE, FLOATS_PER_TILE, CowTileStore, pixelToTile, tileCount } from "./tile.ts";
export type { TileId, TileStore } from "./tile.ts";

export { blendChannel, compositePixel } from "./blend.ts";
export type { BlendMode } from "./blend.ts";

export { LayerTree } from "./layer.ts";
export type { LayerId, LayerNode, AdjustmentCurve } from "./layer.ts";

export { UndoStack } from "./undo.ts";
export type { UndoSnapshot } from "./undo.ts";

export { createRenderTarget, renderCanvas, readPixel } from "./render.ts";
export type { RenderTarget } from "./render.ts";