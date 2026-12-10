/**
 * Tile-scoped undo/redo with copy-on-write snapshots.
 *
 * Each command records only the tiles it modified (via TileStore.takeDirty).
 * Undo restores those tiles from the snapshot; redo re-applies the forward diff.
 * Snapshots are shallow copies of Float32Arrays, so memory scales with changed tiles, not canvas size.
 */

import type { TileId } from "./tile.ts";
import type { CowTileStore } from "./tile.ts";

export interface UndoSnapshot {
  /** Tiles as they were BEFORE the command ran. */
  before: Map<TileId, Float32Array>;
  /** Tiles as they were AFTER the command ran. */
  after: Map<TileId, Float32Array>;
}

export class UndoStack {
  private stack: UndoSnapshot[] = [];
  private pointer = -1; // points to last applied snapshot
  private maxDepth: number;

  constructor(maxDepth = 64) {
    this.maxDepth = maxDepth;
  }

  /** Record a completed command's tile changes. Call after the command mutates the store. */
  push(before: Map<TileId, Float32Array>, after: Map<TileId, Float32Array>): void {
    // Truncate any redo history beyond current pointer.
    if (this.pointer < this.stack.length - 1) {
      this.stack.splice(this.pointer + 1);
    }
    this.stack.push({ before, after });
    this.pointer++;
    // Evict oldest if over limit.
    if (this.stack.length > this.maxDepth) {
      this.stack.shift();
      this.pointer--;
    }
  }

  /** Undo the last command. Returns true if something was undone. */
  undo(store: CowTileStore): boolean {
    if (this.pointer < 0) return false;
    const snap = this.stack[this.pointer];
    store.restore(snap.before);
    this.pointer--;
    return true;
  }

  /** Redo the next command. Returns true if something was redone. */
  redo(store: CowTileStore): boolean {
    if (this.pointer >= this.stack.length - 1) return false;
    this.pointer++;
    const snap = this.stack[this.pointer];
    store.restore(snap.after);
    return true;
  }

  canUndo(): boolean {
    return this.pointer >= 0;
  }

  canRedo(): boolean {
    return this.pointer < this.stack.length - 1;
  }

  clear(): void {
    this.stack = [];
    this.pointer = -1;
  }
}