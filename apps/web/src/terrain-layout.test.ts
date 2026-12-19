import { test } from "node:test";
import assert from "node:assert/strict";
import { BRUSH_INDEX, BRUSHES, cellAt, coverage, defaultScale, emptyLayout, engineFields, paint, parseLayout, UNITY_RESOLUTIONS, UNREAL_RESOLUTIONS } from "./terrain-layout.js";
import { BUILT_IN } from "./surfaces.js";

const HEBREW = /[֐-׿]/;

test("every brush has Hebrew and English names and a colour", () => {
  for (const b of BRUSHES) assert.ok(HEBREW.test(b.he) && b.en && /^#[0-9a-f]{6}$/i.test(b.color), b.id);
});

test("painting changes only the cells under the brush and keeps the old layout for undo", () => {
  const a = emptyLayout(8);
  const water = BRUSH_INDEX.water!;
  const b = paint(a, 0, 0, water, 1);
  assert.equal(b.cells[0], water);
  assert.equal(b.cells.filter((c) => c === water).length, 1);
  assert.equal(a.cells[0], BRUSH_INDEX.grass);
  const c = paint(a, 4, 4, water, 2);
  assert.ok(c.cells.filter((x) => x === water).length > 1);
  assert.deepEqual(cellAt(a, 399, 0, 400), { x: 7, y: 0 });
  assert.equal(cellAt(a, 401, 0, 400), null);
  assert.deepEqual(coverage(b).map((r) => r.brush.id).sort(), ["grass", "water"]);
});

test("engine defaults match Unreal Landscape and Unity Terrain", () => {
  const ue = defaultScale("unreal"), un = defaultScale("unity");
  assert.ok((UNREAL_RESOLUTIONS as readonly number[]).includes(ue.resolution));
  assert.ok((UNITY_RESOLUTIONS as readonly number[]).includes(un.resolution));
  assert.deepEqual(Object.fromEntries(engineFields(ue)), { "Overall Resolution": "1009 × 1009", "Scale X / Y": "100", "Scale Z": "100", "World size (m)": "1008 × 1008" });
  assert.equal(Object.fromEntries(engineFields(un))["Terrain Width / Length"], "1000");
});

test("a saved layout is read back, a broken one is refused", () => {
  const l = paint(emptyLayout(4), 1, 1, 3);
  assert.deepEqual(parseLayout(JSON.stringify(l)), l);
  assert.equal(parseLayout("{"), null);
  assert.equal(parseLayout(JSON.stringify({ size: 2, cells: [0, 0, 0] })), null);
  assert.equal(parseLayout(JSON.stringify({ size: 1, cells: [99] })), null);
});

test("the terrain layout is a chat surface", () => {
  const s = BUILT_IN.find((x) => x.id === "terrain-layout");
  assert.ok(s && typeof s.panel === "function");
  assert.deepEqual([s.kinds, s.phone], [["terrain-layout"], "view+ask"]);
});
