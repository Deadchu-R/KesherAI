import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { MeshImportError, faceCounts, guessUnit, parseObj, parseStl, weldTriangles } from "../../../plugins/model-editor/ui/mesh-import.js";

type Obj = { name: string; positions: Float32Array; normals?: Float32Array; uvs?: Float32Array; index: Uint32Array; polygons: { sizes: Uint16Array; corners: Uint32Array }; groups: Array<{ start: number; count: number; material: string }>; lines?: Uint32Array };

const CUBE = `# a cube of quads
mtllib cube.mtl
v -1 -1 -1
v 1 -1 -1
v 1 1 -1
v -1 1 -1
v -1 -1 1
v 1 -1 1
v 1 1 1
v -1 1 1
vt 0 0
vt 1 0
vt 1 1
vt 0 1
f 1/1 2/2 6/3 5/4
o Cube
usemtl Red
f 5/1 6/2 7/3 8/4
f 4/1 3/2 2/3 1/4
usemtl Blue
f 1 5 8 4
f 2 3 7 6
f 8 7 3 4
`;

test("parseObj keeps quads as faces, triangulates them for drawing, and keeps faces before the first object", () => {
  const { objects, mtllib } = parseObj(CUBE, "cube") as { objects: Obj[]; mtllib: string };
  assert.equal(mtllib, "cube.mtl");
  assert.deepEqual(objects.map((o) => o.name), ["cube", "Cube"]);
  const [first, cube] = objects;
  assert.deepEqual(Array.from(first.polygons.sizes), [4]);
  assert.equal(first.index.length, 6);
  assert.deepEqual(faceCounts(cube.polygons), { tris: 0, quads: 5, ngons: 0 });
  assert.equal(cube.index.length, 5 * 6);
  assert.equal(cube.polygons.corners.length, 20);
  // No vn anywhere: normals are left to the editor; some corners have vt, the rest get (0, 0).
  assert.equal(cube.normals, undefined);
  assert.equal(cube.uvs?.length, (cube.positions.length / 3) * 2);
  // usemtl runs as groups over the triangle list, in order and covering it.
  assert.deepEqual(cube.groups, [{ start: 0, count: 12, material: "Red" }, { start: 12, count: 18, material: "Blue" }]);
  // Every drawn triangle uses corners of the face it came from.
  for (let f = 0, c = 0; f < cube.polygons.sizes.length; c += cube.polygons.sizes[f], f++) {
    const face = new Set(cube.polygons.corners.slice(c, c + 4));
    for (let k = 0; k < 6; k++) assert.ok(face.has(cube.index[f * 6 + k]));
  }
});

test("parseObj cuts a dented quad along the diagonal that does not fold, and fans an n-gon", () => {
  // A dart whose second corner is pushed inside: only the diagonal from that corner keeps both halves facing up.
  const dart = parseObj("v 2 0 0\nv 0.5 0.5 0\nv 0 2 0\nv 0 0 0\nf 1 2 3 4\n").objects[0] as Obj;
  assert.deepEqual(Array.from(dart.index), [1, 2, 3, 1, 3, 0]);
  // The same dart with the dent on the first corner is cut the other way.
  const other = parseObj("v 0.5 0.5 0\nv 0 2 0\nv 0 0 0\nv 2 0 0\nf 1 2 3 4\n").objects[0] as Obj;
  assert.deepEqual(Array.from(other.index), [0, 1, 2, 0, 2, 3]);
  const hex = parseObj("v 1 0 0\nv 0.5 0.8 0\nv -0.5 0.8 0\nv -1 0 0\nv -0.5 -0.8 0\nv 0.5 -0.8 0\nf 1 2 3 4 5 6\n").objects[0] as Obj;
  assert.deepEqual(faceCounts(hex.polygons), { tris: 0, quads: 0, ngons: 1 });
  assert.equal(hex.index.length, 12);
});

test("parseObj reads normals, negative indices, line continuations and l lines; a missing vertex is an error", () => {
  const o = parseObj("v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nf -3//1 -2//1 \\\n -1//1\nl 1 2\n").objects[0] as Obj;
  assert.deepEqual(Array.from(o.normals?.slice(0, 9) ?? []), [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(Array.from(o.lines ?? []), [3, 4]);
  assert.throws(() => parseObj("v 0 0 0\nf 1 2 3\n"), (e: Error & { code?: string }) => e instanceof MeshImportError && e.code === "input");
  assert.throws(() => parseObj("# nothing\n"), /no faces/);
});

/** A binary STL of the given triangles (9 numbers each), with an optional per-triangle attribute word. */
function binaryStl(tris: number[][], attr = 0, header = ""): Uint8Array {
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const dv = new DataView(buf);
  new Uint8Array(buf).set(new TextEncoder().encode(header.slice(0, 80)));
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => { t.forEach((x, c) => dv.setFloat32(84 + i * 50 + 12 + c * 4, x, true)); dv.setUint16(84 + i * 50 + 48, attr, true); });
  return new Uint8Array(buf);
}

const SQUARE = [[0, 0, 0, 10, 0, 0, 10, 10, 0], [0, 0, 0, 10, 10, 0, 0, 10, 0]];

test("parseStl reads binary and text STL, and keeps a binary file's VisCAM colours", () => {
  const bin = parseStl(binaryStl(SQUARE));
  assert.deepEqual(Array.from(bin.positions), SQUARE.flat());
  assert.equal(bin.colors, undefined);
  const red = parseStl(binaryStl(SQUARE, 31 << 10)); // VisCAM: red in the high bits, bit 15 clear
  assert.deepEqual(Array.from(red.colors.slice(0, 3)), [1, 0, 0]);
  // A text file that starts "solid", even one whose length happens to look binary, is read as text.
  const txt = `solid sq\n${SQUARE.map((t) => `facet normal 0 0 1\n outer loop\n${[0, 3, 6].map((k) => `  vertex ${t[k]} ${t[k + 1]} ${t[k + 2]}\n`).join("")} endloop\nendfacet\n`).join("")}endsolid sq\n`;
  assert.deepEqual(Array.from(parseStl(new TextEncoder().encode(txt)).positions), SQUARE.flat());
  assert.throws(() => parseStl(new TextEncoder().encode("hello")), /not an STL/);
});

test("weldTriangles joins corners within eps (a real distance), drops collapsed triangles and keeps colours", () => {
  const w = weldTriangles(Float32Array.from(SQUARE.flat()));
  assert.equal(w.positions.length / 3, 4);
  assert.equal(w.welded, 2);
  assert.deepEqual(Array.from(w.index), [0, 1, 2, 0, 2, 3]);
  // Corners 0.04 apart weld at eps 0.05 and not at 0.01 (also across a grid cell's border).
  const near = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.049, 0.049, 0, 1, 1, 0, 0, 1, 0]);
  assert.equal(weldTriangles(near, { eps: 0.1 }).positions.length / 3, 4);
  assert.equal(weldTriangles(near, { eps: 0.01 }).positions.length / 3, 5);
  const flat = weldTriangles(Float32Array.from([0, 0, 0, 0.001, 0, 0, 1, 1, 0]), { eps: 0.01 });
  assert.equal(flat.dropped, 1);
  assert.equal(flat.index.length, 0);
  const col = weldTriangles(Float32Array.from(SQUARE.flat()), { colors: Float32Array.from(Array(18).fill(0.5)) });
  assert.equal(col.colors?.length, 12);
});

test("guessUnit: CAD STL is millimetres, a large scene file centimetres or millimetres, a small one metres", () => {
  assert.equal(guessUnit("stl", 120), "mm");
  assert.equal(guessUnit("stl", 1.2), "m");
  assert.equal(guessUnit("obj", 180), "cm");
  assert.equal(guessUnit("fbx", 2400), "mm");
  assert.equal(guessUnit("obj", 2), "m");
});
