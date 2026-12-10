/**
 * Hierarchical layer tree with masks, adjustments and blend modes.
 *
 * Each layer holds a reference to its tile data (via TileStore ids) and can have:
 * - A parent (for grouping)
 * - A mask layer (clips children)
 * - An adjustment (applied during compositing)
 * - Blend mode and opacity
 */

import type { TileId } from "./tile.ts";
import type { BlendMode } from "./blend.ts";

export type LayerId = number;

export interface LayerNode {
 id: LayerId;
 name: string;
 visible: boolean;
 opacity: number; // 0–1
 blendMode: BlendMode;
 /** Children of this layer (empty for leaf layers). */
 children: LayerId[];
 /** If set, this layer acts as a mask for its siblings above it in the parent's child list. */
 isMask: boolean;
 /** Adjustment curve applied to children (identity if undefined). */
 adjustment?: AdjustmentCurve;
 /** Tile region this layer covers (in tile coordinates). Undefined = full canvas. */
 bounds?: { tx: number; ty: number; tw: number; th: number };
 /** For pixel layers: map of tile offsets to tile ids in the store. */
 tileMap?: Map<string, TileId>;
}

/** Simple tonal adjustment curve: input → output, both 0–1. */
export interface AdjustmentCurve {
 /** Lookup table of 256 entries. */
 lut: Float32Array;
}

export class LayerTree {
 private layers = new Map<LayerId, LayerNode>();
 private nextId: LayerId = 0;

 /** Create a new root layer. */
 addRoot(name: string): LayerId {
 const id = this.nextId++;
 this.layers.set(id, {
 id,
 name,
 visible: true,
 opacity: 1,
 blendMode: "normal",
 children: [],
 isMask: false,
 });
 return id;
 }

 /** Add a child layer under a parent. Returns the new layer's id. */
 addChild(parentId: LayerId, name: string, isMask = false): LayerId {
 const parent = this.layers.get(parentId);
 if (!parent) throw new Error(`Parent layer ${parentId} not found`);
 const id = this.nextId++;
 const node: LayerNode = {
 id,
 name,
 visible: true,
 opacity: 1,
 blendMode: "normal",
 children: [],
 isMask,
 };
 this.layers.set(id, node);
 parent.children.push(id);
 return id;
 }

 get(id: LayerId): LayerNode | undefined {
 return this.layers.get(id);
 }

 /** Set visibility of a layer. */
 setVisible(id: LayerId, visible: boolean): void {
 const layer = this.layers.get(id);
 if (layer) layer.visible = visible;
 }

 /** Set opacity of a layer. */
 setOpacity(id: LayerId, opacity: number): void {
 const layer = this.layers.get(id);
 if (layer) layer.opacity = Math.max(0, Math.min(1, opacity));
 }

 /** Set blend mode of a layer. */
 setBlendMode(id: LayerId, mode: BlendMode): void {
 const layer = this.layers.get(id);
 if (layer) layer.blendMode = mode;
 }

 /** Assign an adjustment curve to a layer. */
 setAdjustment(id: LayerId, curve: AdjustmentCurve | undefined): void {
 const layer = this.layers.get(id);
 if (layer) layer.adjustment = curve;
 }

 /** Remove a layer and all its descendants. */
 remove(id: LayerId): void {
 const layer = this.layers.get(id);
 if (!layer) return;
 // Recursively remove children first.
 for (const childId of [...layer.children]) {
 this.remove(childId);
 }
 // Remove from parent's children list.
 for (const [, parent] of this.layers) {
 const idx = parent.children.indexOf(id);
 if (idx >= 0) parent.children.splice(idx, 1);
 }
 this.layers.delete(id);
 }

 /** Iterate layers in paint order (depth-first, respecting isMask grouping). */
 *paintOrder(rootId: LayerId): Generator<LayerNode> {
 const root = this.layers.get(rootId);
 if (!root || !root.visible) return;
 yield* this._paintOrderRecursive(root);
 }

 private *_paintOrderRecursive(layer: LayerNode): Generator<LayerNode> {
 if (!layer.visible) return;
 // Group children into masked groups.
 const groups: LayerNode[][] = [];
 let currentGroup: LayerNode[] = [];
 for (const childId of layer.children) {
 const child = this.layers.get(childId);
 if (!child) continue;
 currentGroup.push(child);
 if (child.isMask) {
 groups.push([...currentGroup]);
 currentGroup = [];
 }
 }
 if (currentGroup.length > 0) groups.push(currentGroup);

 for (const group of groups) {
 const mask = group[group.length - 1]?.isMask ? group.pop() : undefined;
 for (const child of group) {
 yield* this._paintOrderRecursive(child);
 }
 if (mask) {
 // Mask is painted last in the group but clips the group above.
 yield* this._paintOrderRecursive(mask);
 }
 }
 yield layer;
 }
}