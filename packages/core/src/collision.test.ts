import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { CollisionError, ENGINES, SHAPES, boxShape, capsuleShape, obbShape, collisionFromWords, collisionName, collisionShape, convexHull, hullShape, hullsShape, meshVolume, shapeMesh, shapeVolume, sphereShape } from "../../../plugins/model-editor/ui/collision.js";

const CUBE = new Float32Array([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, 2, 2, 0, 2, 2, 2, 2, 0, 2, 2]);
/** Points on a unit sphere (lat-long). */
function ball(lat = 16, lon = 24, r = 1): Float32Array {
  const p: number[] = [];
  for (let i = 0; i <= lat; i++) for (let j = 0; j < lon; j++) { const th = (i / lat) * Math.PI, ph = (j / lon) * 2 * Math.PI; p.push(r * Math.sin(th) * Math.cos(ph), r * Math.cos(th), r * Math.sin(th) * Math.sin(ph)); }
  return Float32Array.from(p);
}
/** A pill: a tall cylinder of radius 0.5 along y from -2 to 2. */
function pill(): Float32Array {
  const p: number[] = [];
  for (const y of [-2, 2]) for (let j = 0; j < 20; j++) { const a = (j / 20) * Math.PI * 2; p.push(Math.cos(a) * 0.5, y, Math.sin(a) * 0.5); }
  return Float32Array.from(p);
}
const inside = (h: { positions: Float32Array; index: Uint32Array }, pt: number[], slack = 1e-4) => {
  for (let t = 0; t < h.index.length; t += 3) { // outside any face plane = outside the hull
    const a = h.index[t]! * 3, b = h.index[t + 1]! * 3, c = h.index[t + 2]! * 3, p = h.positions;
    const u = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!], v = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const nn = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!], l = Math.hypot(nn[0]!, nn[1]!, nn[2]!);
    if ((nn[0]! * (pt[0]! - p[a]!) + nn[1]! * (pt[1]! - p[a + 1]!) + nn[2]! * (pt[2]! - p[a + 2]!)) / l > slack) return false;
  }
  return true;
};

test("the box, sphere and capsule fit the corners", () => {
  const b = boxShape(CUBE);
  assert.deepEqual(b, { type: "box", center: [1, 1, 1], half: [1, 1, 1] });
  const s = sphereShape(CUBE);
  assert.ok(Math.abs(s.radius - Math.sqrt(3)) < 1e-5);
  for (let i = 0; i < 8; i++) assert.ok(Math.hypot(CUBE[i * 3]! - s.center[0], CUBE[i * 3 + 1]! - s.center[1], CUBE[i * 3 + 2]! - s.center[2]) <= s.radius + 1e-5);
  const c = capsuleShape(pill());
  assert.equal(c.axis, 1);
  assert.ok(Math.abs(c.radius - 0.5) < 1e-5);
  assert.ok(Math.abs(c.half - 2) < 1e-5, `half ${c.half}`); // the flat end's rim corners need the cap's centre at the end, so the capsule holds every corner
  // a sphere of points: the box-centred sphere is exact
  assert.ok(Math.abs(sphereShape(ball()).radius - 1) < 1e-5);
});

test("the convex hull of a cube is the cube; interior points are ignored", () => {
  const pts = Float32Array.from([...CUBE, 1, 1, 1, 0.5, 1.5, 1]);
  const h = convexHull(pts)!;
  assert.equal(h.positions.length / 3, 8);
  assert.equal(h.index.length / 3, 12);
  assert.ok(Math.abs(meshVolume(h.positions, h.index) - 8) < 1e-5, "outward and the cube's volume");
  assert.ok(inside(h, [1, 1, 1]));
  assert.ok(!inside(h, [3, 1, 1]));
});

test("the hull of a ball holds every point, faces outwards, and is capped by hullShape", () => {
  const pts = ball();
  const h = convexHull(pts)!;
  assert.ok(meshVolume(h.positions, h.index) > 3.5 && meshVolume(h.positions, h.index) < 4.19);
  for (let i = 0; i < pts.length; i += 3) assert.ok(inside(h, [pts[i]!, pts[i + 1]!, pts[i + 2]!]));
  const small = hullShape(pts, 24);
  assert.ok(small.positions.length / 3 <= 24, `${small.positions.length / 3} corners`);
  assert.ok(meshVolume(small.positions, small.index) > 2.5);
  for (let i = 0; i < small.positions.length; i += 3) assert.ok(inside(h, [small.positions[i]!, small.positions[i + 1]!, small.positions[i + 2]!], 1e-3), "inside the exact hull");
  assert.ok(hullShape(pts, 1).positions.length / 3 <= 255);
});

test("a big mesh is thinned first and the hull still holds nearly all of it", () => {
  const pts = ball(100, 100); // 10 100 corners, all on the surface (above the exact limit)
  const h = hullShape(pts, 64);
  assert.ok(h.positions.length / 3 <= 64);
  assert.ok(meshVolume(h.positions, h.index) > 3.6 && meshVolume(h.positions, h.index) < 4.19);
  for (let i = 0; i < pts.length; i += 300) assert.ok(inside(h, [pts[i]!, pts[i + 1]!, pts[i + 2]!], 0.06), "every point is inside the hull, give or take a few hundredths (a 64-corner hull of a ball)");
});

test("flat or empty input has no hull", () => {
  assert.equal(convexHull(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0.5, 0.5, 0])), null);
  assert.equal(convexHull(Float32Array.from([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3])), null);
  assert.throws(() => hullShape(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0])), (e: unknown) => e instanceof CollisionError && e.code === "flat");
  assert.throws(() => boxShape(new Float32Array(0)), CollisionError);
  assert.throws(() => boxShape(Float32Array.from([0, NaN, 0])), (e: unknown) => e instanceof CollisionError && e.code === "input");
  assert.throws(() => collisionShape(CUBE, "cone"), /shape must be/);
});

test("auto picks the simplest shape that fits snugly, else the hull; a flat mesh gets a box", () => {
  assert.equal(collisionShape(CUBE).type, "box");
  assert.equal(collisionShape(ball()).type, "sphere");
  assert.equal(collisionShape(pill()).type, "capsule");
  // an L shape: a box wastes more than a third of the hull, so the hull is used
  const L: number[] = [];
  for (const [x, y, z] of [[0, 0, 0], [4, 0, 0], [4, 0.5, 0], [0.5, 0.5, 0], [0.5, 4, 0], [0, 4, 0]]) { L.push(x!, y!, z!, x!, y!, 1); }
  const auto = collisionShape(Float32Array.from(L));
  assert.equal(auto.type, "hull");
  assert.equal(collisionShape(Float32Array.from([0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 0, 4]), "auto").type, "box");
  assert.deepEqual(collisionShape(CUBE, "box"), boxShape(CUBE));
  assert.ok(SHAPES.includes("hull"));
});

test("shapeMesh draws every kind as a closed outward solid whose volume matches the shape", () => {
  for (const shape of [boxShape(CUBE), sphereShape(ball()), capsuleShape(pill()), hullShape(ball(), 20)]) {
    const m = shapeMesh(shape);
    const v = meshVolume(m.positions, m.index);
    assert.ok(v > 0, `${shape.type} faces outwards`);
    if (shape.type !== "hull") assert.ok(v <= shapeVolume(shape) * 1.001 && v > shapeVolume(shape) * 0.6, `${shape.type} ${v} vs ${shapeVolume(shape)}`);
  }
  assert.equal(shapeMesh(boxShape(CUBE)).index.length / 3, 12);
});

test("names follow each engine", () => {
  assert.equal(collisionName("unreal", "box", "Chair"), "UBX_Chair_00");
  assert.equal(collisionName("unreal", "hull", "Chair_LOD0", 2), "UCX_Chair_02");
  assert.equal(collisionName("unreal", "capsule", "Pole"), "UCP_Pole_00");
  assert.equal(collisionName("unreal", "sphere", "Ball"), "USP_Ball_00");
  assert.equal(collisionName("godot", "box", "Chair"), "Chair_col00-convcolonly");
  assert.equal(collisionName("unity", "hull", "Chair"), "Chair_Collider_00");
  assert.equal(collisionName("generic", "box", ""), "Mesh_collision_00");
  assert.deepEqual(ENGINES, ["generic", "unreal", "unity", "godot"]);
});

test("words about collision, Hebrew and English", () => {
  assert.deepEqual(collisionFromWords("add a box collider for Unreal"), { shape: "box", engine: "unreal" });
  assert.deepEqual(collisionFromWords("convex collision for godot"), { shape: "hull", engine: "godot" });
  assert.deepEqual(collisionFromWords("capsule collision"), { shape: "capsule", engine: "generic" });
  assert.deepEqual(collisionFromWords("הוסף התנגשות"), { shape: "auto", engine: "generic" });
  assert.deepEqual(collisionFromWords("התנגשות קמורה ליוניטי"), { shape: "hull", engine: "unity" });
  assert.equal(collisionFromWords("make it red"), null);
});

/** The corners of a box with half sizes `h`, turned about z by `a` then about y by `b`, moved by `c`. */
function turnedBox(h: number[], a: number, b: number, c = [1, 2, 3]): Float32Array {
  const p: number[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const v = [x * h[0]!, y * h[1]!, z * h[2]!];
    const r1 = [v[0]! * Math.cos(a) - v[1]! * Math.sin(a), v[0]! * Math.sin(a) + v[1]! * Math.cos(a), v[2]!];
    p.push(r1[0]! * Math.cos(b) + r1[2]! * Math.sin(b) + c[0]!, r1[1]! + c[1]!, -r1[0]! * Math.sin(b) + r1[2]! * Math.cos(b) + c[2]!);
  }
  return Float32Array.from(p);
}

test("an oriented box holds every corner of a turned beam with far less volume than the axis-aligned box; auto picks it", () => {
  const beam = turnedBox([3, 0.3, 0.3], 0.6, 0.35);
  const o = obbShape(beam), box = boxShape(beam);
  assert.equal(o.type, "obb");
  for (let i = 0; i < 8; i++) {
    for (let a = 0; a < 3; a++) {
      const d = [0, 1, 2].reduce((t, q) => t + (beam[i * 3 + q]! - o.center[q]) * o.axes[a][q], 0);
      assert.ok(Math.abs(d) <= o.half[a] + 1e-4, `corner ${i} axis ${a}`);
    }
  }
  assert.ok(shapeVolume(o) < shapeVolume(box) * 0.25, `${shapeVolume(o)} vs ${shapeVolume(box)}`);
  assert.ok(Math.abs(shapeVolume(o) - 8 * 3 * 0.3 * 0.3) < 0.05);
  assert.equal(collisionShape(beam, "auto").type, "obb");
  // a plain box stays a box in auto; the drawn mesh has the shape's volume
  assert.equal(collisionShape(CUBE, "auto").type, "box");
  const m = shapeMesh(o);
  assert.ok(Math.abs(Math.abs(meshVolume(m.positions, m.index)) - shapeVolume(o)) < 1e-3);
  assert.equal(collisionName("unreal", "obb", "Beam"), "UBX_Beam_00");
  assert.equal(collisionName("unity", "obb", "Beam"), "Beam_Collider_00");
  assert.ok(SHAPES.includes("obb"));
  // a turned box with three different sides is found exactly
  const crate = turnedBox([1, 2, 0.5], 0.9, -0.4);
  assert.ok(Math.abs(shapeVolume(obbShape(crate)) - 8 * 1 * 2 * 0.5) < 1e-2);
});

/** Boxes (x0, y0, z0, x1, y1, z1) as one triangle mesh (they may overlap: the parts of a hand-made L or U). */
function boxesMesh(boxes: number[][]): { positions: number[]; index: number[] } {
  const cube = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
  const idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  const positions: number[] = [], index: number[] = [];
  boxes.forEach((b, k) => {
    for (let i = 0; i < 8; i++) positions.push(b[0]! + cube[i * 3]! * (b[3]! - b[0]!), b[1]! + cube[i * 3 + 1]! * (b[4]! - b[1]!), b[2]! + cube[i * 3 + 2]! * (b[5]! - b[2]!));
    for (const v of idx) index.push(k * 8 + v);
  });
  return { positions, index };
}

const totalVolume = (hulls: Array<{ positions: Float32Array; index: Uint32Array }>) => hulls.reduce((s, h) => s + shapeVolume({ type: "hull", ...h }), 0);

test("hullsShape splits an L into hulls that hold every corner with less volume than one hull; a cube stays one hull", () => {
  const L = boxesMesh([[0, 0, 0, 2, 1, 1], [0, 1, 0, 1, 2, 1]]);
  const r = hullsShape(L.positions, L.index);
  assert.equal(r.type, "hulls");
  assert.ok(r.hulls.length >= 2 && r.hulls.length <= 8);
  for (let i = 0; i < L.positions.length; i += 3) assert.ok(r.hulls.some((h) => inside(h, [L.positions[i]!, L.positions[i + 1]!, L.positions[i + 2]!])), `corner ${i / 3}`);
  assert.ok(totalVolume(r.hulls) < shapeVolume(hullShape(L.positions)) * 0.95);
  assert.ok(totalVolume(r.hulls) >= 3 - 1e-3);
  const cube = boxesMesh([[0, 0, 0, 1, 1, 1]]);
  assert.equal(hullsShape(cube.positions, cube.index).hulls.length, 1);
  assert.equal(hullsShape(L.positions, L.index, { maxHulls: 1 }).hulls.length, 1);
});

test("hullsShape gives a U three hulls; collisionShape takes it and the names are numbered", () => {
  const U = boxesMesh([[0, 0, 0, 3, 1, 1], [0, 1, 0, 1, 3, 1], [2, 1, 0, 3, 3, 1]]);
  const r = collisionShape(U.positions, "hulls", { index: U.index }) as unknown as { hulls: Array<{ positions: Float32Array; index: Uint32Array }> };
  assert.ok(r.hulls.length >= 3);
  assert.ok(totalVolume(r.hulls) < shapeVolume(hullShape(U.positions)) * 0.8);
  assert.ok(SHAPES.includes("hulls"));
  assert.equal(collisionName("unreal", "hull", "Ring", 1), "UCX_Ring_01");
  assert.throws(() => hullsShape([0, 0, 0, 1, 0, 0, 0, 1, 0], null), CollisionError);
});
