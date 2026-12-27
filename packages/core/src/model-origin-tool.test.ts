import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSkin } from "./model-bones-tool.js";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { modelOriginTool, originGlb, type OriginApi } from "./model-origin-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";

const dir = join(import.meta.dirname, "../../../plugins/model-editor/ui");
const glb = await loadSkin(join(dir, "skin.js"));
const origin = (await import(pathToFileURL(join(dir, "origin.js")).href)) as OriginApi;
const out = (r: unknown) => (r as { output: string }).output;

const P = [0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1];
const I = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 2,3,7, 2,7,6, 0,4,7, 0,7,3, 1,2,6, 1,6,5];
const Q90Y = [0, Math.SQRT1_2, 0, Math.SQRT1_2]; // a quarter turn about y

/** A cube GLB: node 0 "Box" (moved, turned, scaled) with a child node 1 "Lid"; extra node fields can be added. */
function cubeGlb(node: Record<string, unknown> = {}, extra: Partial<Gltf> & Record<string, unknown> = {}): Uint8Array {
  const pos = new Float32Array(P), idx = new Uint16Array(I);
  const bin = new Uint8Array(pos.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0); bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const json = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], scene: 0,
    nodes: [{ name: "Box", mesh: 0, translation: [5, 1, -2], rotation: Q90Y, scale: [2, 2, 2], children: [1], ...node }, { name: "Lid", translation: [0, 1, 0] }],
    meshes: [{ name: "BoxMesh", primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [1, 1, 1] }, { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength }],
    buffers: [{ byteLength: bin.length }], ...extra,
  };
  return new Uint8Array(glb.writeGlb(json, bin));
}
const rot = (q: number[], v: number[]) => { const [x, y, z, w] = q as [number, number, number, number], [a, b, c] = v as [number, number, number], tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a); return [a + w * tx + (y * tz - z * ty), b + w * ty + (z * tx - x * tz), c + w * tz + (x * ty - y * tx)]; };
/** Every world-space corner of node 0's mesh and the world place of the child node. */
function worldOf(bytes: Uint8Array) {
  const r = glb.readGlb(bytes)!, json = r.json as unknown as Gltf;
  const n = json.nodes![0]!, c = json.nodes![1]!, pos = readAcc(json, r.bin, json.meshes![0]!.primitives![0]!.attributes!.POSITION, "float") as Float32Array;
  const at = (local: number[]) => { const s = rot(n.rotation ?? [0, 0, 0, 1], local.map((v, i) => v * (n.scale ?? [1, 1, 1])[i]!)); return s.map((v, i) => v + (n.translation ?? [0, 0, 0])[i]!); };
  return { corners: Array.from({ length: pos.length / 3 }, (_, i) => at([pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!])), child: at(c.translation ?? [0, 0, 0]), json, accessor: json.accessors![json.meshes![0]!.primitives![0]!.attributes!.POSITION!] as Record<string, unknown> };
}
const close = (a: number[][], b: number[][]) => a.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - b[i]![k]!) < 1e-5, `${i}.${k}: ${v} vs ${b[i]![k]}`)));

test("every mode keeps the shape and the child where they were in the world", () => {
  const before = worldOf(cubeGlb());
  for (const mode of ["center", "bottom", "top", "mass", "world"]) {
    const r = originGlb(origin, glb, cubeGlb(), mode);
    assert.ok(!("error" in r), mode);
    const after = worldOf(r.bytes);
    close(after.corners, before.corners);
    close([after.child], [before.child]);
  }
});

test("bottom puts the origin on the base, and the accessor box follows", () => {
  const r = originGlb(origin, glb, cubeGlb({ rotation: undefined, scale: undefined }), "bottom");
  assert.ok(!("error" in r));
  const w = worldOf(r.bytes);
  assert.deepEqual(w.accessor.min, [-0.5, 0, -0.5]);
  assert.deepEqual(w.accessor.max, [0.5, 1, 0.5]);
  assert.deepEqual((w.json.nodes![0]!.translation as number[]).map((v) => Math.round(v * 1000) / 1000), [5.5, 1, -1.5]);
});

test("meshes that cannot be moved are left alone and said so", () => {
  assert.match((originGlb(origin, glb, cubeGlb({ skin: 0 }), "center") as { error: string }).error, /skinned/);
  assert.match((originGlb(origin, glb, cubeGlb({ matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1] }), "center") as { error: string }).error, /matrix/);
  assert.match((originGlb(origin, glb, cubeGlb({}, { animations: [{ channels: [{ target: { node: 0 } }] }] }), "center") as { error: string }).error, /animated/);
  assert.match((originGlb(origin, glb, cubeGlb({}, { nodes: [{ name: "A", mesh: 0 }, { name: "B", mesh: 0 }] }), "center") as { error: string }).error, /shared/);
  assert.match((originGlb(origin, glb, cubeGlb(), "center", "Nope") as { error: string }).error, /No mesh named/);
  assert.match((originGlb(origin, glb, cubeGlb(), "sideways") as { error: string }).error, /mode must be/);
  assert.match((originGlb(origin, glb, new Uint8Array([1, 2, 3]), "center") as { error: string }).error, /not a GLB/);
  assert.match((originGlb(origin, glb, cubeGlb({ rotation: undefined, scale: undefined, translation: [0, 0, 0] }), "world") as { error: string }).error, /already/);
});

test("the tool writes a new file beside the original and refuses to overwrite", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-origin-"));
  try {
    await writeFile(join(root, "box.glb"), cubeGlb());
    const tool = modelOriginTool({ load: async () => ({ origin, glb }) });
    const ctx = { workspace: root } as never;
    assert.match(out(await tool.run({ glb: "box.glb", mode: "bottom" }, ctx)), /Moved the origin \(bottom\) of 1 mesh.*box\.origin\.glb/);
    assert.equal((await readFile(join(root, "box.origin.glb"))).subarray(0, 4).toString(), "glTF");
    assert.match(out(await tool.run({ glb: "box.glb", mode: "bottom" }, ctx)), /Could not write the new file/);
    assert.match(out(await tool.run({ glb: "../x.glb", mode: "top" }, ctx)), /Could not find/);
    assert.match(out(await tool.run({ glb: "box.txt", mode: "top" }, ctx)), /needs a \.glb/);
    assert.equal(groupOfTool("model_origin"), "bones");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("vertex, face and point origins keep the shape and the child in place", () => {
  const before = worldOf(cubeGlb());
  for (const [mode, where] of [["vertex", { near: [0.9, 0.9, 0.1] }], ["face", { near: [0.5, 0.5, 1] }], ["point", { point: [0.25, 0.5, 0.75] }]] as const) {
    const r = originGlb(origin, glb, cubeGlb(), mode, undefined, where);
    assert.ok(!("error" in r), mode);
    if ("error" in r) return;
    assert.equal(r.moved, 1);
    const after = worldOf(r.bytes);
    close(after.corners, before.corners);
    close([after.child], [before.child]);
  }
  // the vertex mode really lands on a corner: the nearest corner to (0.9, 0.9, 0.1) is (1, 1, 0) = corner 2
  const v = originGlb(origin, glb, cubeGlb(), "vertex", undefined, { near: [0.9, 0.9, 0.1] });
  if ("error" in v) throw new Error(v.error);
  const w = worldOf(v.bytes), t = (w.json.nodes![0]!.translation as number[]);
  assert.ok(Math.hypot(t[0]! - 5, t[1]! - 1, t[2]! + 2) > 0.1, "the node moved to the corner's place");
  const r = glb.readGlb(v.bytes)!, pos = readAcc(r.json as unknown as Gltf, r.bin, (r.json as unknown as Gltf).meshes![0]!.primitives![0]!.attributes!.POSITION, "float") as Float32Array;
  assert.deepEqual(Array.from(pos.subarray(6, 9)), [0, 0, 0], "corner 2 is the origin now");
});

test("cursor origin keeps the shape and the child in place; the cursor may come from the file", () => {
  const before = worldOf(cubeGlb());
  // the cursor in the scene = the world place of the cube's corner (0.25, 0.5, 0.75) under the node's transform
  const t = [5, 1, -2], c = rot(Q90Y, [0.5, 1, 1.5]).map((v, i) => v + t[i]!);
  const r = originGlb(origin, glb, cubeGlb(), "cursor", undefined, { cursor: c });
  if ("error" in r) throw new Error(r.error);
  close(worldOf(r.bytes).corners, before.corners);
  close([worldOf(r.bytes).child], [before.child]);
  const nt = worldOf(r.bytes).json.nodes![0]!.translation as number[];
  close([nt], [c]); // the node now sits at the cursor
  const saved = originGlb(origin, glb, cubeGlb({ extras: { cursor3d: c } }), "cursor");
  if ("error" in saved) throw new Error(saved.error);
  close([saved.bytes.length ? (worldOf(saved.bytes).json.nodes![0]!.translation as number[]) : []], [c]);
  assert.match((originGlb(origin, glb, cubeGlb(), "cursor") as { error: string }).error, /cursor/);
});

test("vertex, face and point need their place", () => {
  assert.match((originGlb(origin, glb, cubeGlb(), "vertex") as { error: string }).error, /near/);
  assert.match((originGlb(origin, glb, cubeGlb(), "face", undefined, { near: [0, 0] }) as { error: string }).error, /near/);
  assert.match((originGlb(origin, glb, cubeGlb(), "point") as { error: string }).error, /point/);
  assert.match((originGlb(origin, glb, cubeGlb(), "nope") as { error: string }).error, /vertex, face, point/);
});
