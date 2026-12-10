import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSkin } from "./model-bones-tool.js";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { unwrapGlb, type UnwrapApi } from "./model-unwrap-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";
import { EXPOSURE_AREAS } from "../../shared/src/tool-exposure.js";

const dir = join(import.meta.dirname, "../../../plugins/model-editor/ui");
const glb = await loadSkin(join(dir, "skin.js"));
const api = (await import(pathToFileURL(join(dir, "uv-unwrap.js")).href)) as UnwrapApi;

const P = [0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1];
const I = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 2,3,7, 2,7,6, 0,4,7, 0,7,3, 1,2,6, 1,6,5];

/** A cube GLB with a normal per corner and optional UVs. */
function cubeGlb(uvs?: number[]): Uint8Array {
  const pos = new Float32Array(P), idx = new Uint16Array(I), nrm = new Float32Array(P.map((v) => (v ? 0.577 : -0.577)));
  const parts: ArrayBufferView[] = [pos, idx, nrm, ...(uvs ? [new Float32Array(uvs)] : [])];
  const offsets: number[] = [];
  let total = 0;
  for (const p of parts) { offsets.push(total); total += (p.byteLength + 3) & ~3; }
  const bin = new Uint8Array(total);
  parts.forEach((p, i) => bin.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), offsets[i]));
  const json = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], scene: 0, nodes: [{ name: "Box", mesh: 0 }],
    meshes: [{ name: "BoxMesh", primitives: [{ attributes: { POSITION: 0, NORMAL: 2, ...(uvs ? { TEXCOORD_0: 3 } : {}) }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 8, type: "VEC3" },
      ...(uvs ? [{ bufferView: 3, componentType: 5126, count: 8, type: "VEC2" }] : []),
    ],
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: p.byteLength })),
    buffers: [{ byteLength: bin.length }],
  };
  return new Uint8Array(glb.writeGlb(json, bin));
}

test("unwrap by angle seams writes six islands with normals copied along", () => {
  const r = unwrapGlb(api, glb, cubeGlb(), { op: "unwrap" });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.islands, 6);
  assert.ok(r.stretch.worst < 1.01);
  const back = glb.readGlb(r.bytes)!, json = back.json as unknown as Gltf, prim = json.meshes![0]!.primitives![0]!;
  assert.deepEqual(Object.keys(prim.attributes!).sort(), ["NORMAL", "POSITION", "TEXCOORD_0"]);
  const n = (readAcc(json, back.bin, prim.attributes!.POSITION, "float") as Float32Array).length / 3;
  assert.equal(n, 24);
  const nrm = readAcc(json, back.bin, prim.attributes!.NORMAL, "float") as Float32Array;
  assert.equal(nrm.length, 72);
});

test("seam points cut along the edges between two corners; angle 0 leaves only those", () => {
  const r = unwrapGlb(api, glb, cubeGlb(), { op: "unwrap", angle: 0, points: [[[0, 0, 0], [0, 0, 1]]] });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.islands, 1);
  assert.equal(r.cut, 0, "the path itself opens the cube, nothing more is cut");
});

test("relax needs UVs and says when the layout is already even", () => {
  const none = unwrapGlb(api, glb, cubeGlb(), { op: "relax" });
  assert.ok("error" in none && /no UVs/.test(none.error));
  const flat = unwrapGlb(api, glb, cubeGlb(P.map((_, i) => (i % 3 === 0 ? P[i]! : 0)).filter((_, i) => i % 3 === 0).flatMap((u, k) => [u, P[k * 3 + 1]!])), { op: "relax" });
  assert.ok("error" in flat);
});

test("errors: bad op, not a GLB, unknown mesh", () => {
  assert.ok("error" in unwrapGlb(api, glb, cubeGlb(), { op: "nope" as never }));
  assert.ok("error" in unwrapGlb(api, glb, new Uint8Array(20), { op: "unwrap" }));
  const r = unwrapGlb(api, glb, cubeGlb(), { op: "unwrap", mesh: "Nope" });
  assert.ok("error" in r && /No mesh named/.test(r.error));
});

test("the tool is in the 3D chat group and the connector's 3D area", () => {
  assert.equal(groupOfTool("model_unwrap"), "bones");
  assert.ok(EXPOSURE_AREAS.find((a) => a.id === "3d")!.tools.test("model_unwrap"));
});

test("mark saves the seams in the node extras without changing the mesh; unwrap then uses them and re-saves them for the new corners", () => {
  const marked = unwrapGlb(api, glb, cubeGlb(), { op: "mark", angle: 0, points: [[[0, 0, 0], [0, 0, 1]]] });
  assert.ok(!("error" in marked));
  if ("error" in marked) return;
  assert.equal(marked.seams, 1);
  const back = glb.readGlb(marked.bytes)!, json = back.json as unknown as Gltf & { nodes: Array<{ extras?: Record<string, { v: number; n: number; idx: number; e: number[] }> }> };
  assert.deepEqual(json.nodes[0]!.extras!.kesherSeams, { v: 1, n: 8, idx: 36, e: [0, 4] });
  assert.equal(json.accessors!.length, 3, "no geometry was added");
  // The file's seam is used by an unwrap with no angle and no points: the one cut opens the cube, as in the points test above.
  const un = unwrapGlb(api, glb, marked.bytes, { op: "unwrap", angle: 0 });
  assert.ok(!("error" in un));
  if ("error" in un) return;
  assert.equal(un.islands, 1);
  const again = glb.readGlb(un.bytes)!, j2 = again.json as unknown as typeof json;
  const saved = j2.nodes[0]!.extras!.kesherSeams!;
  assert.equal(saved.n, readAcc(j2, again.bin, j2.meshes![0]!.primitives![0]!.attributes!.POSITION, "float").length / 3, "tied to the new corners");
  // `saved: false` ignores what the file holds, so the lone angle-0 unwrap has no seam of its own and opens the closed cube itself.
  const ignored = unwrapGlb(api, glb, marked.bytes, { op: "unwrap", angle: 0, saved: false });
  assert.ok(!("error" in ignored));
  if (!("error" in ignored)) assert.ok(ignored.cut > 0);
});

test("seams saved for other corners are ignored", () => {
  const marked = unwrapGlb(api, glb, cubeGlb(), { op: "mark", angle: 0, points: [[[0, 0, 0], [0, 0, 1]]] });
  if ("error" in marked) throw new Error(marked.error);
  const back = glb.readGlb(marked.bytes)!, json = back.json as unknown as { nodes: Array<{ extras?: Record<string, { n: number }> }> };
  json.nodes[0]!.extras!.kesherSeams!.n = 9;
  const edited = new Uint8Array(glb.writeGlb(back.json, back.bin));
  const un = unwrapGlb(api, glb, edited, { op: "unwrap", angle: 0 });
  assert.ok(!("error" in un));
  if (!("error" in un)) assert.ok(un.cut > 0, "the stale seam is not used");
});
