import { test } from "node:test";
import assert from "node:assert/strict";
import { bevel, BevelError, bevelFromWords, cleanBevelPlan, edgeAt, edgeKey, edgeLines, sharpEdges, toggleEdge, widthFor, LIMITS, CONTOURS, contourAt, cleanContour } from "../../../plugins/model-editor/ui/bevel.js";

/** A unit cube with 8 shared corners and 12 triangles (outward winding). */
function cube() {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]);
  const index = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { positions, index };
}
/** The same cube with its own corners per face (24 corners, as an exporter writes it). */
function splitCube() {
  const c = cube(), positions: number[] = [];
  for (const i of c.index) positions.push(c.positions[i * 3], c.positions[i * 3 + 1], c.positions[i * 3 + 2]);
  return { positions: Float32Array.from(positions) };
}
type M = { positions: Float32Array; index?: Uint32Array | null };
/** Every edge of the result (corners welded by place) is used by exactly two triangles, and the volume. */
function closed(m: M): { open: number; volume: number } {
  const key = (i: number) => [0, 1, 2].map((k) => Math.round(m.positions[i * 3 + k] * 1e4)).join(",");
  const n = m.index ? m.index.length : m.positions.length / 3;
  const at = (j: number) => (m.index ? m.index[j] : j);
  const edges = new Map<string, number>();
  let volume = 0;
  for (let t = 0; t < n; t += 3) {
    const ids = [0, 1, 2].map((j) => key(at(t + j)));
    for (let j = 0; j < 3; j++) { const a = ids[j], b = ids[(j + 1) % 3]; if (a === b) continue; const k = a < b ? `${a}|${b}` : `${b}|${a}`; edges.set(k, (edges.get(k) ?? 0) + 1); }
    const p = [0, 1, 2].map((j) => [0, 1, 2].map((k) => m.positions[at(t + j) * 3 + k]));
    volume += (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
  }
  return { open: [...edges.values()].filter((c) => c !== 2).length, volume };
}

test("sharp edges of a cube are its 12 edges (not the face diagonals), also with split corners", () => {
  assert.equal(sharpEdges(cube(), 30).length, 12);
  assert.equal(sharpEdges(splitCube(), 30).length, 12);
  assert.equal(sharpEdges(cube(), 100).length, 0);
});

test("edgeAt takes the nearest inside edge of the clicked triangle; a diagonal is an edge too", () => {
  const m = cube();
  assert.equal(edgeAt(m, 0, [0.5, 0.05, 0]), edgeKey(0, 1)); // triangle 0 = (0,2,1) on z=0
  assert.equal(edgeAt(m, 99, [0, 0, 0]), null);
  assert.equal(edgeAt({ positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]) }, 0, [0.5, 0, 0]), null); // an open border
});

test("one edge, one segment: a closed chamfer that takes a little volume", () => {
  const m = cube(), k = edgeKey(0, 1);
  const r = bevel(m, [k], { width: 0.1, segments: 1 });
  assert.equal(r.beveled, 1);
  assert.equal(closed(r).open, 0);
  assert.ok(closed(r).volume < 1 && closed(r).volume > 0.98);
  assert.ok(r.index.length / 3 > 12);
});

test("segments round the profile and stay closed", () => {
  for (const s of [2, 4, 8]) {
    const r = bevel(cube(), [edgeKey(0, 1)], { width: 0.2, segments: s });
    assert.equal(closed(r).open, 0, `segments ${s}`);
  }
  const flat = closed(bevel(cube(), [edgeKey(0, 1)], { width: 0.2, segments: 1 })).volume;
  const round = closed(bevel(cube(), [edgeKey(0, 1)], { width: 0.2, segments: 6 })).volume;
  assert.ok(round > flat, "a rounded profile keeps more of the corner than a chamfer");
});

test("all 12 edges: corners with three edges are filled, the result is closed", () => {
  for (const s of [1, 3]) for (const m of [cube(), splitCube()]) {
    const r = bevel(m, sharpEdges(m, 30), { width: 0.1, segments: s });
    assert.equal(r.beveled, 12);
    assert.equal(closed(r).open, 0, `segments ${s}`);
    assert.ok(closed(r).volume < 1 && closed(r).volume > 0.8);
  }
});

test("two edges meeting at a corner (an L) stay closed", () => {
  const r = bevel(cube(), [edgeKey(0, 1), edgeKey(1, 2)], { width: 0.1, segments: 2 });
  assert.equal(closed(r).open, 0);
});

test("corners not on a chosen edge do not move; uv stay per corner", () => {
  const m = { ...cube(), uv: Float32Array.from({ length: 16 }, (_, i) => i / 16) };
  const r = bevel(m, [edgeKey(0, 1)], { width: 0.1 });
  assert.equal(r.uv!.length, (r.positions.length / 3) * 2);
  const has = (x: number, y: number, z: number) => { for (let i = 0; i < r.positions.length; i += 3) if (r.positions[i] === x && r.positions[i + 1] === y && r.positions[i + 2] === z) return true; return false; };
  assert.ok(has(1, 1, 1) && has(0, 1, 1) && has(1, 1, 0));
});

test("a width that is too big is lowered and said so", () => {
  const r = bevel(cube(), [edgeKey(0, 1)], { width: 5 });
  assert.equal(r.clamped, true);
  assert.ok(r.width < 0.5);
  assert.equal(bevel(cube(), [edgeKey(0, 1)], { width: 0.05 }).clamped, false);
});

test("refusals: bones, no usable edge, too many triangles, a broken mesh", () => {
  const m = cube();
  assert.throws(() => bevel({ ...m, skinned: true }, [edgeKey(0, 1)]), (e: BevelError) => e.code === "bones");
  assert.throws(() => bevel(m, []), (e: BevelError) => e.code === "none");
  assert.throws(() => bevel(m, ["9|10"]), (e: BevelError) => e.code === "none");
  assert.throws(() => bevel({ positions: Float32Array.from([0, 0, NaN, 1, 0, 0, 0, 1, 0]) }, ["0|1"]), (e: BevelError) => e.code === "input");
  assert.throws(() => bevel({ positions: Float32Array.from(Array.from({ length: LIMITS.tris * 9 + 9 }, (_, i) => i % 7)) }, ["0|1"]), (e: BevelError) => e.code === "bigInput");
  // The input itself is capped before any work (by triangles, and by corners), and the other entry points refuse it too.
  const tris = LIMITS.inTris + 1;
  const bigIdx = { positions: new Float32Array(9), index: new Uint32Array(tris * 3) };
  assert.throws(() => bevel(bigIdx, ["0|1"]), (e: BevelError) => e.code === "bigInput");
  assert.throws(() => sharpEdges(bigIdx, 30), (e: BevelError) => e.code === "bigInput");
  assert.throws(() => bevel({ positions: new Float32Array((LIMITS.inVerts + 1) * 3), index: Uint32Array.from([0, 1, 2]) }, ["0|1"]), (e: BevelError) => e.code === "bigInput");
  assert.doesNotThrow(() => bevel(m, [edgeKey(0, 1)]));
  const skipped = bevel(m, [edgeKey(0, 1), "x|y"]);
  assert.equal(skipped.skipped, 1);
});

test("the edges' lines and the selection toggle", () => {
  const m = cube();
  assert.equal(edgeLines(m, [edgeKey(0, 1), "nope"]).length, 6);
  const a = toggleEdge(new Set(), "0|1");
  assert.deepEqual([...a], ["0|1"]);
  assert.equal(toggleEdge(a, "0|1").size, 0);
  assert.equal(a.size, 1);
});

test("width follows the part's size within the limits", () => {
  assert.equal(widthFor(2, 5), 0.1);
  assert.equal(widthFor(1, 999), 0.25);
  assert.equal(widthFor(1, 0.0001), 0.002);
});

test("words and the model's plan become a clean bevel request", () => {
  assert.equal(bevelFromWords("make it red"), null);
  assert.deepEqual(bevelFromWords("bevel the edges"), { width: 3, segments: 2, angle: 30 });
  assert.deepEqual(bevelFromWords("round the edges smoothly 5%"), { width: 5, segments: 3, angle: 30 });
  assert.deepEqual(bevelFromWords("chamfer 40 percent"), { width: 25, segments: 1, angle: 30 });
  assert.equal(bevelFromWords("עגל את הקצוות 4 אחוז")?.width, 4);
  assert.equal(bevelFromWords("חתוך פינות")?.segments, 1);
  assert.equal(cleanBevelPlan(null), null);
  assert.equal(cleanBevelPlan(false), null);
  assert.deepEqual(cleanBevelPlan(true), { width: 3, segments: 2, angle: 30 });
  assert.deepEqual(cleanBevelPlan({ width: "abc", segments: 99, angle: -5 }), { width: 3, segments: 8, angle: 1 });
});

test("contour curves: mirrored halves, the cube stays closed, a cove takes more away than the round profile", () => {
  assert.equal(contourAt(null, 0.5), 0.5);
  assert.equal(contourAt(CONTOURS.cove, 0.25), contourAt(CONTOURS.cove, 0.75));
  assert.equal(contourAt([0.3, 0.6, 1], 0.5), 1);
  assert.equal(contourAt([0.3, 0.6, 1], 0), 0);
  assert.deepEqual(cleanContour([9, "x", -9]), [1, 0, -1]);
  assert.equal(cleanContour("round"), null);
  const all = sharpEdges(cube(), 30), vol = (contour: unknown) => {
    const r = closed(bevel(cube(), all, { width: 0.1, segments: 6, contour }));
    assert.equal(r.open, 0);
    return r.volume;
  };
  const round = vol(null), flat = vol(CONTOURS.flat), cove = vol(CONTOURS.cove);
  assert.ok(cove < flat && flat < round && round < 1, `${cove} ${flat} ${round}`);
  for (const c of Object.values(CONTOURS)) vol(c);
});
