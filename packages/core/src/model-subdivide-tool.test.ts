import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSkin } from "./model-bones-tool.js";
import { modelSubdivideTool, smoothNormals, subdivideGlb, type SubdivideApi } from "./model-subdivide-tool.js";

const dir = join(import.meta.dirname, "../../../plugins/model-editor/ui");
const glb = await loadSkin(join(dir, "skin.js"));
const sub = (await import(pathToFileURL(join(dir, "subdivide.js")).href)) as SubdivideApi;
const out = (r: unknown) => (r as { output: string }).output;

const P = [0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1];
const I = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 2,3,7, 2,7,6, 0,4,7, 0,7,3, 1,2,6, 1,6,5];

/** A GLB with one cube mesh named "Box" (indexed, uint16, with uv), plus extra primitive fields. */
function cubeGlb(prim: Record<string, unknown> = {}, extraAttr: Record<string, number> = {}): Uint8Array {
  const pos = new Float32Array(P), idx = new Uint16Array(I), uv = new Float32Array(16);
  const bin = new Uint8Array(pos.byteLength + idx.byteLength + 4 + uv.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0); bin.set(new Uint8Array(idx.buffer), pos.byteLength); bin.set(new Uint8Array(uv.buffer), pos.byteLength + idx.byteLength + 4);
  const json = {
    asset: { version: "2.0" }, nodes: [{ name: "Box", mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
    meshes: [{ name: "BoxMesh", primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 2, ...extraAttr }, indices: 1, ...prim }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: "VEC3" }, { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" }, { bufferView: 2, componentType: 5126, count: 8, type: "VEC2" }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength }, { buffer: 0, byteOffset: pos.byteLength + idx.byteLength + 4, byteLength: uv.byteLength }],
    buffers: [{ byteLength: bin.length }],
  };
  return new Uint8Array(glb.writeGlb(json, bin));
}

test("smoothNormals: a flat square points up, and corners at one place share one normal", () => {
  const n = smoothNormals(Float32Array.from([0,0,0, 1,0,0, 0,0,1, 0,0,0, 0,0,1, -1,0,0]), Uint32Array.from([0,2,1, 3,4,5]));
  for (let i = 0; i < 6; i++) assert.ok(Math.abs(Math.hypot(n[i * 3]!, n[i * 3 + 1]!, n[i * 3 + 2]!) - 1) < 1e-6);
  assert.ok(Math.abs(n[1]!) > 0.99);
});

test("a cube GLB becomes a rounded mesh with four times the triangles, indices, uv and normals", () => {
  const r = subdivideGlb(sub, glb, cubeGlb(), 1);
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.trisBefore, 12); assert.equal(r.trisAfter, 48);
  const back = glb.readGlb(r.bytes)!;
  const prim = (back.json.meshes as Array<{ primitives: Array<{ attributes: Record<string, number>; indices: number }> }>)[0]!.primitives[0]!;
  const acc = back.json.accessors as Array<{ count: number; type: string; min?: number[] }>;
  assert.equal(acc[prim.indices]!.count, 144);
  assert.equal(acc[prim.attributes.POSITION!]!.count, acc[prim.attributes.NORMAL!]!.count);
  assert.equal(acc[prim.attributes.TEXCOORD_0!]!.count, acc[prim.attributes.POSITION!]!.count);
  assert.ok(acc[prim.attributes.POSITION!]!.min!.length === 3 && acc[prim.attributes.POSITION!]!.min!.every(Number.isFinite), "the new bounds are written");
});

test("skinned, non-triangle and a bad mesh name are refused or left, with a reason", () => {
  assert.match((subdivideGlb(sub, glb, cubeGlb(), 1, "Nope") as { error: string }).error, /No mesh named/);
  assert.match((subdivideGlb(sub, glb, cubeGlb({ mode: 1 }), 1) as { error: string }).error, /not a triangle mesh/);
  assert.match((subdivideGlb(sub, glb, cubeGlb({}, { JOINTS_0: 2 }), 1) as { error: string }).error, /skinned/);
  assert.match((subdivideGlb(sub, glb, new Uint8Array([1, 2, 3]), 1) as { error: string }).error, /not a GLB/);
});

test("other per-corner data is dropped and said so", () => {
  const r = subdivideGlb(sub, glb, cubeGlb({}, { COLOR_0: 2 }), 1);
  assert.ok(!("error" in r) && r.dropped.includes("COLOR_0"));
});

test("the tool writes a new file beside the original and never overwrites it", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-sub-"));
  try {
    const original = cubeGlb();
    await writeFile(join(ws, "box.glb"), original);
    const tool = modelSubdivideTool({ load: async () => ({ sub, glb }) });
    const ctx = { workspace: ws } as never;
    const text = out(await tool.run({ glb: "box.glb", levels: 2 }, ctx));
    assert.match(text, /12 -> 192 triangles/);
    assert.deepEqual(new Uint8Array(await readFile(join(ws, "box.glb"))), original);
    assert.ok((await readFile(join(ws, "box.smooth.glb"))).length > original.length);
    assert.match(out(await tool.run({ glb: "box.glb", out: "box.glb" }, ctx)), /new .glb/);
    assert.match(out(await tool.run({ glb: "../x.glb" }, ctx)), /Could not find/);
    assert.match(out(await tool.run({ glb: "box.txt" }, ctx)), /needs a .glb/);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("a file that claims billions of corners through a zero stride is refused, not allocated", () => {
  const r = glb.readGlb(cubeGlb())!;
  const json = r.json as unknown as { accessors: Array<{ count: number }>; bufferViews: Array<{ byteStride?: number }> };
  json.accessors[0]!.count = 1_000_000_000;
  json.bufferViews[0]!.byteStride = 0;
  const bad = new Uint8Array(glb.writeGlb(r.json, r.bin));
  const res = subdivideGlb(sub, glb, bad, 1);
  assert.ok("error" in res);
  assert.match((res as { error: string }).error, /unusable stride|Nothing to change/);
});

test("edges creased in the 3D editor stay sharp, and their halves are saved for the editor", () => {
  const read = glb.readGlb(cubeGlb())!;
  const json = read.json as unknown as { nodes: Array<{ extras?: { kesherCreases?: { keys: string[]; n: number; idx: number } } }> };
  json.nodes[0]!.extras = { kesherCreases: { keys: ["0|1"], n: 8, idx: 36 } };
  const creased = subdivideGlb(sub, glb, new Uint8Array(glb.writeGlb(read.json, read.bin)), 1);
  const plain = subdivideGlb(sub, glb, cubeGlb(), 1);
  assert.ok(!("error" in creased) && !("error" in plain));
  if ("error" in creased || "error" in plain) return;
  assert.notDeepEqual(creased.bytes, plain.bytes);
  const kept = (glb.readGlb(creased.bytes)!.json as unknown as typeof json).nodes[0]!.extras!.kesherCreases!;
  assert.equal(kept.keys.length, 2);
  assert.equal(kept.idx, 144);
});

test("crease weights are kept in the node extras, and a plain key list still reads as weight 1", () => {
  type Kept = { keys: string[]; weights?: number[]; n: number; idx: number };
  type Extras = { nodes: Array<{ extras?: { kesherCreases?: Kept } }> };
  const run = (kc: Kept) => {
    const read = glb.readGlb(cubeGlb())!;
    (read.json as unknown as Extras).nodes[0]!.extras = { kesherCreases: kc };
    return subdivideGlb(sub, glb, new Uint8Array(glb.writeGlb(read.json, read.bin)), 1);
  };
  const old = run({ keys: ["0|1"], n: 8, idx: 36 }), one = run({ keys: ["0|1"], weights: [1], n: 8, idx: 36 }), part = run({ keys: ["0|1"], weights: [0.75], n: 8, idx: 36 });
  assert.ok(!("error" in old) && !("error" in one) && !("error" in part));
  if ("error" in old || "error" in one || "error" in part) return;
  assert.deepEqual(old.bytes, one.bytes);
  assert.notDeepEqual(old.bytes, part.bytes);
  const kept = (glb.readGlb(part.bytes)!.json as unknown as Extras).nodes[0]!.extras!.kesherCreases!;
  assert.equal(kept.keys.length, 2);
  assert.deepEqual(kept.weights, [0.5, 0.5]);
  const full = (glb.readGlb(old.bytes)!.json as unknown as Extras).nodes[0]!.extras!.kesherCreases!;
  assert.equal(full.weights, undefined);
});
