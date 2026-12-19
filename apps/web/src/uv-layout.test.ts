import { test } from "node:test";
import assert from "node:assert/strict";
import { editIsland, editLabel, islandBox, islandsFromAtlas, packIslands, snapToBorder } from "./uv-layout";

const sq = (id: string, s: number, o = 0) => ({ id, uv: [o, o, o + s, o, o + s, o + s, o, o + s] });

test("packed islands stay in the square and do not overlap", () => {
  const out = packIslands([sq("a", 0.6, 3), sq("b", 0.6, 5), sq("c", 0.3, 9)]);
  const boxes = out.map(islandBox);
  for (const b of boxes) {
    assert.ok(b.minU >= 0 && b.minV >= 0 && b.maxU <= 1 && b.maxV <= 1);
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      const apart = a.maxU <= b.minU || b.maxU <= a.minU || a.maxV <= b.minV || b.maxV <= a.minV;
      assert.ok(apart, `${i} and ${j} overlap`);
    }
  }
});

test("an xatlas result splits into islands by shared vertices", () => {
  // two triangles sharing vertices 1,2 plus one separate triangle
  const uvs = [0, 0, 0.1, 0, 0, 0.1, 0.1, 0.1, 0.5, 0.5, 0.6, 0.5, 0.5, 0.6];
  const islands = islandsFromAtlas(uvs, [0, 1, 2, 1, 3, 2, 4, 5, 6]);
  assert.equal(islands.length, 2);
  assert.equal(islands[0]!.uv.length, 8);
  assert.equal(islands[1]!.uv.length, 6);
});

test("packing nothing gives nothing", () => {
  assert.deepEqual(packIslands([]), []);
});

test("flip u mirrors around the centre", () => {
  const f = editIsland({ id: "t", uv: [0, 0, 1, 0, 0, 1] }, { kind: "flip", axis: "u" });
  assert.deepEqual(f.uv, [1, 0, 0, 0, 1, 1]);
});

test("rotate a quarter turn keeps the box size", () => {
  const r = editIsland(sq("a", 0.2, 0.4), { kind: "rotate", radians: Math.PI / 2 });
  const b = islandBox(r);
  assert.ok(Math.abs(b.maxU - b.minU - 0.2) < 1e-9);
});

test("snap moves an island near the border onto it", () => {
  const b = islandBox(snapToBorder(sq("a", 0.3, 0.01)));
  assert.ok(Math.abs(b.minU) < 1e-9 && Math.abs(b.minV) < 1e-9);
});

test("labels exist in Hebrew and English", () => {
  assert.equal(editLabel("flip", "he"), "היפוך");
  assert.equal(editLabel("flip", "en"), "Flip");
});
