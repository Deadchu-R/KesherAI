import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { cleanGlb, findNonManifoldEdges, modelCleanTool, repairNonManifoldEdges, type CleanApi } from "./model-clean-tool.js";
import { CUBE_I, CUBE_P, glbApi, meshGlb } from "./model-fixture.js";
import { groupOfTool } from "./chat-tool-groups.js";
import { EXPOSURE_AREAS } from "@kesher/shared";

const glb = await glbApi;
const api = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/mesh-clean.js")).href)) as CleanApi;
const out = (r: unknown) => (r as { output: string }).output;

/** The first primitive of a result, read back. */
function readBack(bytes: Uint8Array) {
  const back = glb.readGlb(bytes)!, json = back.json as unknown as Gltf, prim = json.meshes![0]!.primitives![0]!;
  return {
    pos: readAcc(json, back.bin, prim.attributes!.POSITION, "float") as Float32Array,
    idx: readAcc(json, back.bin, prim.indices, "index") as Uint32Array,
    nrm: prim.attributes!.NORMAL === undefined ? undefined : readAcc(json, back.bin, prim.attributes!.NORMAL, "float") as Float32Array,
  };
}

/** The cube as 36 separate corners (every triangle on its own), with a flat triangle and a stray corner added. */
async function looseCube(): Promise<Uint8Array> {
  const positions: number[] = [], normals: number[] = [];
  CUBE_I.forEach((v) => { positions.push(CUBE_P[v * 3]!, CUBE_P[v * 3 + 1]!, CUBE_P[v * 3 + 2]!); normals.push(0, 0, 1); });
  positions.push(0, 0, 0, 0, 0, 0, 1, 0, 0, 5, 5, 5);
  normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1);
  const index = Array.from({ length: 39 }, (_, i) => i);
  return meshGlb({ positions, index, normals });
}

test("clean merges the corners of a loose cube, drops the flat triangle and the stray corner", async () => {
  const src = await looseCube(), copy = src.slice();
  const r = cleanGlb(api, glb, src, "clean");
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.deepEqual(src, copy);
  assert.equal(r.degenerate, 1);
  const b = readBack(r.bytes);
  assert.equal(b.idx.length, 36);
  assert.ok(b.pos.length / 3 <= 8 * 3, "corners with the same normal merge; the fixture has one normal for all so 8 places remain");
  assert.equal(b.nrm!.length, b.pos.length);
});

test("flip and recalc: an inside-out cube comes out facing outwards, a good one is not touched", async () => {
  const good = await meshGlb({ positions: CUBE_P, index: CUBE_I });
  const flipped = cleanGlb(api, glb, good, "flip");
  assert.ok(!("error" in flipped));
  if ("error" in flipped) return;
  assert.equal(flipped.flipped, 12);
  const back = cleanGlb(api, glb, flipped.bytes, "recalc");
  assert.ok(!("error" in back));
  if ("error" in back) return;
  assert.equal(back.flipped, 12);
  assert.deepEqual([...readBack(back.bytes).idx], CUBE_I);
  const same = cleanGlb(api, glb, good, "recalc");
  assert.ok(!("error" in same) && same.flipped === 0);
});

test("normals follow the flipped winding", async () => {
  const nrm = CUBE_P.map((v) => (v ? 0.577 : -0.577));
  const r = cleanGlb(api, glb, await meshGlb({ positions: CUBE_P, index: CUBE_I, normals: nrm }), "flip");
  assert.ok(!("error" in r));
  if ("error" in r) return;
  const b = readBack(r.bytes);
  assert.ok(Math.abs(b.nrm![3]! + 0.577) < 1e-5, "a corner of the cube that pointed to +x now points the other way");
});

test("a bad op, name or file is explained, a morphing mesh is listed", async () => {
  const src = await meshGlb({ positions: CUBE_P, index: CUBE_I });
  assert.match((cleanGlb(api, glb, src, "x") as { error: string }).error, /op must be/);
  assert.match((cleanGlb(api, glb, src, "clean", 0, "Nope") as { error: string }).error, /No mesh named/);
  assert.match((cleanGlb(api, glb, new Uint8Array(40), "clean") as { error: string }).error, /not a GLB/);
  const read = glb.readGlb(src)!, json = read.json as unknown as Gltf;
  (json.meshes![0]!.primitives![0] as { targets?: unknown[] }).targets = [{ POSITION: 0 }];
  assert.match((cleanGlb(api, glb, new Uint8Array(glb.writeGlb(json as never, read.bin)), "clean") as { error: string }).error, /Nothing to change.*morphing/);
});

test("model_clean writes a new file, never over a file, and is in the 3D area", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-clean-"));
  try {
    await writeFile(join(ws, "box.glb"), await looseCube());
    const tool = modelCleanTool({ load: async () => ({ clean: api, glb }) });
    const text = out(await tool.run({ glb: "box.glb", op: "clean", distance: 0.001 }, { workspace: ws } as never));
    assert.match(text, /Cleaned 1 mesh part: merged \d+ corners, dropped 1 flat triangle\. Saved as box\.clean\.glb/);
    assert.ok(glb.readGlb(await readFile(join(ws, "box.clean.glb"))));
    assert.match(out(await tool.run({ glb: "box.glb", op: "clean" }, { workspace: ws } as never)), /Could not write/);
    assert.match(out(await tool.run({ glb: "nope.glb", op: "flip" }, { workspace: ws } as never)), /Could not find/);
    assert.match(out(await tool.run({ glb: "box.txt", op: "flip" }, { workspace: ws } as never)), /needs a \.glb/);
  } finally { await rm(ws, { recursive: true, force: true }); }
  assert.equal(groupOfTool("model_clean"), "bones");
  assert.ok(EXPOSURE_AREAS.find((a) => a.id === "3d")!.tools.test("model_clean"));
});

test("fill closes the missing top of a cube and loose removes a floating triangle", async () => {
  // The cube without its last two triangles (a hole), plus a far-away triangle.
  const open = Array.from(CUBE_I.slice(0, 30));
  const holeOnly = await meshGlb({ positions: [...CUBE_P], index: open });
  const r = cleanGlb(api, glb, holeOnly, "fill");
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.filled, 1);
  assert.equal(r.added, 2);
  assert.equal(readBack(r.bytes).idx.length, 36);
  const again = cleanGlb(api, glb, r.bytes, "fill");
  assert.ok("error" in again && /no hole/.test(again.error), "a closed mesh has no hole to close");
  const withBit = await meshGlb({ positions: [...CUBE_P, 9, 9, 9, 10, 9, 9, 9, 10, 9], index: [...CUBE_I, 8, 9, 10] });
  const l = cleanGlb(api, glb, withBit, "loose");
  assert.ok(!("error" in l));
  if ("error" in l) return;
  assert.equal(l.removed, 1);
  assert.equal(readBack(l.bytes).idx.length, 36);
  assert.ok("error" in cleanGlb(api, glb, await meshGlb({ positions: [...CUBE_P], index: [...CUBE_I] }), "loose"));
});

const fanPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0]);
const fanIdx = Uint32Array.from([0, 1, 2, 0, 1, 3, 0, 1, 4]);

test("findNonManifoldEdges: a fan of three faces on one edge", () => {
  const r = findNonManifoldEdges(fanIdx);
  assert.equal(r.nonManifold.length, 1);
  assert.deepEqual([r.nonManifold[0]!.a, r.nonManifold[0]!.b, r.nonManifold[0]!.faces], [0, 1, [0, 1, 2]]);
  assert.equal(r.boundary.length, 6);
});

test("repairNonManifoldEdges: no edge is used by more than two faces afterwards", () => {
  const uv = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1, 2, 2]);
  const r = repairNonManifoldEdges({ positions: fanPos, index: fanIdx, uv });
  assert.equal(r.found, 1);
  assert.equal(r.fixed, 1);
  assert.equal(findNonManifoldEdges(r.mesh.index).nonManifold.length, 0);
  assert.equal(r.mesh.positions.length / 3, 7);
  assert.equal(r.mesh.uv!.length / 2, 7);
  assert.deepEqual(Array.from(r.mesh.positions.subarray(15, 18)), [0, 0, 0]);
  assert.deepEqual(Array.from(r.mesh.uv!.subarray(10, 12)), [0, 0]);
});

test("repairNonManifoldEdges: a clean cube comes back unchanged", () => {
  const idx = Uint32Array.from(CUBE_I), pos = new Float32Array(CUBE_P);
  const r = repairNonManifoldEdges({ positions: pos, index: idx });
  assert.equal(r.found, 0);
  assert.equal(r.mesh.positions, pos);
  assert.equal(r.mesh.index, idx);
});

test("findNonManifoldEdges: an open plane has boundary edges only", () => {
  const r = findNonManifoldEdges([0, 1, 2, 1, 3, 2]);
  assert.equal(r.nonManifold.length, 0);
  assert.equal(r.boundary.length, 4);
});
