import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CowTileStore, tileCount, FLOATS_PER_TILE } from "./tile.ts";
import { compositePixel, blendChannel } from "./blend.ts";
import { LayerTree } from "./layer.ts";
import { UndoStack } from "./undo.ts";
import { createRenderTarget, renderCanvas, readPixel } from "./render.ts";

describe("canvas-core tile store", () => {
  it("returns zero tile for unwritten ids", () => {
    const store = new CowTileStore();
    const tile = store.get(999);
    assert.equal(tile.length, FLOATS_PER_TILE);
    assert.equal(tile[0], 0);
  });

  it("getMutable creates and marks dirty", () => {
    const store = new CowTileStore();
    const tile = store.getMutable(0);
    tile[0] = 0.5;
    const dirty = store.takeDirty();
    assert.equal(dirty.size, 1);
    assert.equal(dirty.get(0)?.[0], 0.5);
  });

  it("restore replaces tile contents", () => {
    const store = new CowTileStore();
    store.getMutable(0)[0] = 1;
    const snap = new Map([[0, new Float32Array(FLOATS_PER_TILE)]]);
    store.restore(snap);
    assert.equal(store.get(0)[0], 0);
  });
});

describe("canvas-core blend modes", () => {
  it("normal returns source", () => {
    assert.equal(blendChannel("normal", 0.2, 0.8), 0.8);
  });

  it("multiply multiplies", () => {
    assert.ok(Math.abs(blendChannel("multiply", 0.5, 0.4) - 0.2) < 1e-6);
  });

  it("compositePixel handles zero backdrop alpha", () => {
    const [r, g, b, a] = compositePixel("normal", 0, 0, 0, 0, 1, 0, 0, 1, 1);
    assert.equal(r, 1);
    assert.equal(a, 1);
  });
});

describe("canvas-core layer tree", () => {
  it("adds root and child layers", () => {
    const tree = new LayerTree();
    const root = tree.addRoot("Background");
    const child = tree.addChild(root, "Foreground");
    const node = tree.get(child);
    assert.ok(node);
    assert.equal(node.name, "Foreground");
  });

  it("paintOrder yields visible layers", () => {
    const tree = new LayerTree();
    const root = tree.addRoot("Root");
    tree.addChild(root, "A");
    const b = tree.addChild(root, "B");
    tree.setVisible(b, false);
    const names: string[] = [];
    for (const layer of tree.paintOrder(root)) names.push(layer.name);
    assert.ok(names.includes("A"));
    assert.ok(!names.includes("B"));
  });
});

describe("canvas-core undo stack", () => {
  it("undo restores before snapshot", () => {
    const store = new CowTileStore();
    const before = new Map([[0, new Float32Array(FLOATS_PER_TILE)]]);
    store.getMutable(0)[0] = 1;
    const after = store.takeDirty();
    const stack = new UndoStack();
    stack.push(before, after);
    stack.undo(store);
    assert.equal(store.get(0)[0], 0);
  });

  it("redo re-applies after snapshot", () => {
    const store = new CowTileStore();
    const before = new Map([[0, new Float32Array(FLOATS_PER_TILE)]]);
    store.getMutable(0)[0] = 1;
    const after = store.takeDirty();
    const stack = new UndoStack();
    stack.push(before, after);
    stack.undo(store);
    stack.redo(store);
    assert.equal(store.get(0)[0], 1);
  });
});

describe("canvas-core renderer", () => {
  it("renders a single opaque pixel", () => {
    const store = new CowTileStore();
    const tile = store.getMutable(0);
    // Set pixel (0,0) to red, fully opaque.
    tile[0] = 1; tile[1] = 0; tile[2] = 0; tile[3] = 1;

    const tree = new LayerTree();
    const root = tree.addRoot("Layer");
    const layerNode = tree.get(root)!;
    layerNode.tileMap = new Map([["0,0", 0]]);
    layerNode.bounds = { tx: 0, ty: 0, tw: 1, th: 1 };

    const target = createRenderTarget(1, 1);
    renderCanvas(store, tree, root, target);
    const px = readPixel(target, 0, 0);
    assert.ok(px);
    assert.ok(Math.abs(px[0] - 1) < 1e-5);
    assert.ok(Math.abs(px[3] - 1) < 1e-5);
  });

  it("readPixel returns null outside bounds", () => {
    const target = createRenderTarget(1, 1);
    assert.equal(readPixel(target, 100, 100), null);
  });
});

describe("canvas-core tile math", () => {
  it("tileCount rounds up", () => {
    const tc = tileCount(100, 65);
    assert.equal(tc.w, 2);
    assert.equal(tc.h, 2);
  });
});