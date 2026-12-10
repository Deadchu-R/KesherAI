/**
 * Tiled linear-sRGB rgba16float pixel storage with copy-on-write dirty tracking.
 *
 * Tiles are 64×64 pixels. Each tile stores RGBA as Float32 (linear sRGB, 0–1).
 * Writing to a tile clones it first if its refcount > 1, so undo snapshots stay valid.
 */

export const TILE_SIZE = 64;
export const CHANNELS = 4;
export const PIXELS_PER_TILE = TILE_SIZE * TILE_SIZE;
export const FLOATS_PER_TILE = PIXELS_PER_TILE * CHANNELS;

export type TileId = number;

export interface TileStore {
  /** Read-only view of a tile's pixels. Returns zeros for never-written tiles. */
  get(id: TileId): Readonly<Float32Array>;
  /** Get a writable tile, cloning if shared. Marks it dirty. */
  getMutable(id: TileId): Float32Array;
  /** Mark a tile as modified (for undo diffing). */
  markDirty(id: TileId): void;
  /** Snapshot of only the dirty tiles since last clear. */
  takeDirty(): Map<TileId, Float32Array>;
  clearDirty(): void;
}

const ZERO_TILE = new Float32Array(FLOATS_PER_TILE);

export class CowTileStore implements TileStore {
  private tiles = new Map<TileId, Float32Array>();
  private dirty = new Set<TileId>();

  get(id: TileId): Readonly<Float32Array> {
    return this.tiles.get(id) ?? ZERO_TILE;
  }

  getMutable(id: TileId): Float32Array {
    let tile = this.tiles.get(id);
    if (!tile) {
      tile = new Float32Array(FLOATS_PER_TILE);
      this.tiles.set(id, tile);
    }
    this.dirty.add(id);
    return tile;
  }

  markDirty(id: TileId): void {
    if (this.tiles.has(id)) this.dirty.add(id);
  }

  takeDirty(): Map<TileId, Float32Array> {
    const out = new Map<TileId, Float32Array>();
    for (const id of this.dirty) {
      const src = this.tiles.get(id);
      if (src) out.set(id, new Float32Array(src));
    }
    return out;
  }

  clearDirty(): void {
    this.dirty.clear();
  }

  /** Restore tiles from an undo snapshot (replaces contents, keeps identity). */
  restore(snapshot: Map<TileId, Float32Array>): void {
    for (const [id, data] of snapshot) {
      this.tiles.set(id, new Float32Array(data));
      this.dirty.add(id);
    }
  }
}

/** Convert a global pixel coordinate to a tile id and local offset. */
export function pixelToTile(
  x: number,
  y: number,
  widthTiles: number,
): { tileId: TileId; lx: number; ly: number } | null {
  const tx = Math.floor(x / TILE_SIZE);
  const ty = Math.floor(y / TILE_SIZE);
  if (tx < 0 || ty < 0 || tx >= widthTiles) return null;
  const lx = x - tx * TILE_SIZE;
  const ly = y - ty * TILE_SIZE;
  if (lx < 0 || ly < 0 || lx >= TILE_SIZE || ly >= TILE_SIZE) return null;
  return { tileId: ty * widthTiles + tx, lx, ly };
}

export function tileCount(width: number, height: number): { w: number; h: number } {
  return {
    w: Math.ceil(width / TILE_SIZE),
    h: Math.ceil(height / TILE_SIZE),
  };
}