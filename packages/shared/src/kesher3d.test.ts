import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeQuadMesh, encodeQuadMesh, kesher3dParts, NO_VERTEX, quadMeshProblem, readKesher3d, type Kesher3dProject, type QuadMesh } from "./kesher3d.js";

/** A unit quad plus one triangle on it. */
const quad = (): QuadMesh => ({
  id: "plane-1",
  name: "Plane",
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 2, 0]),
  faces: new Uint32Array([0, 1, 2, 3, 3, 2, 4, NO_VERTEX]),
});

/** The smallest valid glTF binary header (magic, version 2, length). */
const glb = () => {
  const b = new Uint8Array(12);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, 12, true);
  return b;
};

const project = (): Kesher3dProject => ({
  name: "Chair",
  createdAt: 1,
  updatedAt: 2,
  meshes: [quad()],
  ops: [
    { seq: 1, at: 10, op: "mesh.add", args: { kind: "plane" } },
    { seq: 2, at: 20, op: "mesh.extrude", args: { faces: [0], by: 0.5 } },
  ],
  preview: glb(),
});

test(".kesher3d: a project goes to parts and back the same (meshes, triangle faces, log, preview)", () => {
  const parts = kesher3dParts(project());
  assert.deepEqual(Object.keys(parts).sort(), ["manifest.json", "meshes/plane-1.bin", "ops.jsonl", "preview.glb"]);
  const back = readKesher3d(parts);
  assert.equal(back.name, "Chair");
  assert.deepEqual([...back.meshes[0]!.positions], [...quad().positions]);
  assert.deepEqual([...back.meshes[0]!.faces], [...quad().faces]);
  assert.deepEqual(back.ops.map((o) => o.op), ["mesh.add", "mesh.extrude"]);
  assert.deepEqual(back.ops[1]!.args, { faces: [0], by: 0.5 });
  assert.equal(back.preview?.length, 12);
  const manifest = JSON.parse(new TextDecoder().decode(parts["manifest.json"]));
  assert.deepEqual([manifest.format, manifest.version, manifest.meshes[0].vertices, manifest.meshes[0].faces, manifest.ops.count], ["kesher3d", 1, 5, 2, 2]);
});

test(".kesher3d: bad meshes are refused when written and when read", () => {
  assert.match(quadMeshProblem({ ...quad(), faces: new Uint32Array([0, 1, 2, 9]) }) ?? "", /past the vertices/);
  assert.match(quadMeshProblem({ ...quad(), faces: new Uint32Array([0, NO_VERTEX, 2, 3]) }) ?? "", /past the vertices/);
  assert.match(quadMeshProblem({ ...quad(), id: "../x" }) ?? "", /not allowed/);
  assert.match(quadMeshProblem({ ...quad(), positions: new Float32Array([0, 0]) }) ?? "", /whole vertices/);
  assert.match(quadMeshProblem({ ...quad(), positions: new Float32Array([NaN, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 2, 0]) }) ?? "", /not a number/);
  assert.throws(() => kesher3dParts({ ...project(), meshes: [quad(), quad()] }), /two meshes/);
  const bytes = encodeQuadMesh(quad());
  assert.throws(() => decodeQuadMesh(bytes.slice(0, bytes.length - 4), "a", "a"), /length/);
  assert.throws(() => decodeQuadMesh(new Uint8Array(16), "a", "a"), /KQM1/);
  // A buffer that claims huge counts is refused before anything is allocated.
  const huge = bytes.slice();
  new DataView(huge.buffer).setUint32(4, 0xfffffff0, true);
  assert.throws(() => decodeQuadMesh(huge, "a", "a"), /too big/);
});

test(".kesher3d: reading checks the manifest, the log and the preview, and ignores unknown parts", () => {
  const parts = kesher3dParts(project());
  assert.throws(() => readKesher3d({}), /no manifest/);
  const set = (m: Record<string, unknown>) => ({ ...parts, "manifest.json": new TextEncoder().encode(JSON.stringify(m)) });
  const manifest = JSON.parse(new TextDecoder().decode(parts["manifest.json"]));
  assert.throws(() => readKesher3d(set({ ...manifest, format: "other" })), /not a \.kesher3d/);
  assert.throws(() => readKesher3d(set({ ...manifest, version: 2 })), /newer/);
  assert.throws(() => readKesher3d(set({ ...manifest, meshes: [{ id: "../../etc", name: "x" }] })), /not allowed/);
  assert.throws(() => readKesher3d(set({ ...manifest, meshes: [{ id: "gone", name: "x" }] })), /missing/);
  assert.throws(() => readKesher3d({ ...parts, "ops.jsonl": new TextEncoder().encode('{"seq":2,"at":1,"op":"x","args":{}}') }), /operation 1/);
  assert.throws(() => readKesher3d({ ...parts, "preview.glb": new Uint8Array(20) }), /glTF/);
  assert.throws(() => kesher3dParts({ ...project(), ops: [{ seq: 1, at: 1, op: "Bad Op!", args: {} }] }), /operation 1/);
  const extra = readKesher3d({ ...parts, "evil/../../x.exe": new Uint8Array(3) });
  assert.equal(extra.meshes.length, 1);
  // No log and no preview: an empty project still reads.
  const bare = kesher3dParts({ name: "", createdAt: 0, updatedAt: 0, meshes: [], ops: [] });
  assert.deepEqual(readKesher3d(bare).ops, []);
  assert.equal(readKesher3d(bare).preview, undefined);
});
