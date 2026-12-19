import assert from "node:assert/strict";
import { test } from "node:test";
import { readKesher3d, kesher3dParts } from "@kesher/shared";
import { kesher3dFromBody, kesher3dToBody, packKesher3d, unpackKesher3d } from "./kesher3d-file.js";
// @ts-expect-error plain browser module of the 3D editor, no types
import { logOp, MAX_OPS, NO_VERTEX, projectBody, quadsFromTriangles, readProjectBody, trianglesFromQuads } from "../../../plugins/model-editor/ui/kesher3d-project.js";

/** A square drawn as two triangles (a, b, c then a, c, d) and one lone triangle. */
const positions = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]);
const index = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6]);

test("kesher3d project: two triangles sharing an edge become one quad, a lone one stays a triangle, and back", () => {
  const q = quadsFromTriangles(index, 7);
  assert.equal(q.length, 8);
  assert.deepEqual([...q.subarray(4)], [4, 5, 6, NO_VERTEX]);
  // Back to triangles: the same faces with the same turning (as sets of corner rotations).
  const t = [...trianglesFromQuads(q)];
  const norm = (a: number[]) => { const i = a.indexOf(Math.min(...a)); return [...a.slice(i), ...a.slice(0, i)].join(","); };
  const tris = (a: number[]) => Array.from({ length: a.length / 3 }, (_, i) => norm(a.slice(i * 3, i * 3 + 3))).sort();
  assert.deepEqual(tris(t), tris([...index]));
  // No index: corners in order; two triangles with no shared edge stay apart.
  assert.deepEqual([...quadsFromTriangles(null, 6)], [0, 1, 2, NO_VERTEX, 3, 4, 5, NO_VERTEX]);
});

test("kesher3d project: the log numbers its steps, skips bad names, keeps plain JSON and drops the oldest", () => {
  let log = logOp([], "mesh.solidify", { share: 0.02 }, 1);
  log = logOp(log, "Bad Name", {}, 2);
  log = logOp(log, "modifiers.set", { f: () => 1, n: 1 }, 3);
  assert.deepEqual(log, [{ seq: 1, at: 1, op: "mesh.solidify", args: { share: 0.02 } }, { seq: 2, at: 3, op: "modifiers.set", args: { n: 1 } }]);
  let big: unknown[] = [];
  for (let i = 0; i < MAX_OPS + 3; i++) big = logOp(big, "mesh.add", {}, i);
  assert.equal(big.length, MAX_OPS);
  assert.deepEqual((big[0] as { seq: number; at: number }), { seq: 1, at: 3, op: "mesh.add", args: {} });
});

test("kesher3d project: the editor's body packs as a valid .kesher3d and opens back to the same parts", () => {
  const glb = new Uint8Array(20);
  new DataView(glb.buffer).setUint32(0, 0x46546c67, true);
  new DataView(glb.buffer).setUint32(4, 2, true);
  new DataView(glb.buffer).setUint32(8, 20, true);
  const ops = logOp([], "project.save", { name: "Box" }, 5);
  const body = projectBody("Box", [{ id: "bad id!", name: "Part", positions, index }], ops, glb, 3);
  const p = kesher3dFromBody(JSON.parse(JSON.stringify(body)), 9);
  assert.equal(p.createdAt, 3);
  assert.equal(p.updatedAt, 9);
  assert.equal(p.meshes[0]!.id, "m1");
  // The shared format accepts it, and it survives a zip round trip.
  assert.doesNotThrow(() => readKesher3d(kesher3dParts(p)));
  const back = readProjectBody(JSON.parse(JSON.stringify(kesher3dToBody(unpackKesher3d(packKesher3d(p))))));
  assert.equal(back.name, "Box");
  assert.deepEqual([...back.parts[0].positions], [...positions]);
  assert.equal(back.parts[0].index.length, index.length);
  assert.equal(back.ops[0].op, "project.save");
  assert.equal(back.preview.length, 20);
});

test("kesher3d project: a body with missing or broken buffers is refused before anything is written", () => {
  assert.throws(() => kesher3dFromBody({ meshes: [] }), /needs meshes and ops/);
  assert.throws(() => kesher3dFromBody({ meshes: [{ id: "m1", name: "x", positions: "AAA=", faces: "" }], ops: [] }), /not whole numbers/);
  // Faces that point past the corners: the shared check refuses it when packed.
  const bad = kesher3dFromBody({ meshes: [{ id: "m1", name: "x", positions: Buffer.from(new Float32Array(9).buffer).toString("base64"), faces: Buffer.from(new Uint32Array([0, 1, 7, NO_VERTEX]).buffer).toString("base64") }], ops: [] });
  assert.throws(() => packKesher3d(bad));
});
