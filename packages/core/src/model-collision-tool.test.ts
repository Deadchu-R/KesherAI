import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { collisionGlb, modelCollisionTool, type CollisionApi } from "./model-collision-tool.js";
import { CUBE_I, CUBE_P, glbApi, meshGlb } from "./model-fixture.js";
import { groupOfTool } from "./chat-tool-groups.js";
import { EXPOSURE_AREAS } from "@kesher/shared";

const glb = await glbApi;
const api = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/collision.js")).href)) as CollisionApi;
const out = (r: unknown) => (r as { output: string }).output;
type Json = Gltf & { scenes: Array<{ nodes: number[] }> };
const jsonOf = (b: Uint8Array) => glb.readGlb(b)!.json as unknown as Json;

test("a box collision node is added beside the mesh, in its place, with Unreal's name and the numbers in extras", async () => {
  const src = await meshGlb({ positions: CUBE_P, index: CUBE_I }, "Crate"), copy = src.slice();
  const r = collisionGlb(api, glb, src, { shape: "auto", engine: "unreal" });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.deepEqual(src, copy);
  assert.deepEqual(r.added, [{ node: "UBX_Crate_00", shape: "box" }]);
  const json = jsonOf(r.bytes);
  assert.deepEqual(json.nodes!.map((n) => n.name), ["Crate", "UBX_Crate_00"]);
  assert.deepEqual(json.scenes[0]!.nodes, [0, 1]);
  const extras = (json.nodes![1] as { extras: { kesherCollision: { shape: string; half: number[]; center: number[] } } }).extras.kesherCollision;
  assert.equal(extras.shape, "box");
  assert.deepEqual(extras.half, [0.5, 0.5, 0.5]);
  const back = glb.readGlb(r.bytes)!, prim = json.meshes![json.nodes![1]!.mesh!]!.primitives![0]!;
  assert.equal((readAcc(json, back.bin, prim.indices, "index") as Uint32Array).length / 3, 12);
});

test("shape, engine and hull size are honoured; a transformed node's transform is copied", async () => {
  // a ball-ish point cloud as a tetra fan is not needed: use the cube but ask for a hull and a sphere
  const src = await meshGlb({ positions: CUBE_P, index: CUBE_I }, "Crate");
  const read = glb.readGlb(src)!, j = read.json as unknown as Json;
  (j.nodes![0] as { translation?: number[] }).translation = [5, 0, 0];
  const moved = new Uint8Array(glb.writeGlb(j as never, read.bin));
  const hull = collisionGlb(api, glb, moved, { shape: "hull", engine: "godot" });
  assert.ok(!("error" in hull));
  if ("error" in hull) return;
  assert.equal(hull.added[0]!.node, "Crate_col00-convcolonly");
  assert.deepEqual((jsonOf(hull.bytes).nodes![1] as { translation: number[] }).translation, [5, 0, 0]);
  const sph = collisionGlb(api, glb, moved, { shape: "sphere", engine: "unity" });
  assert.ok(!("error" in sph) && sph.added[0]!.node === "Crate_Collider_00");
  const cap = collisionGlb(api, glb, moved, { shape: "capsule" });
  assert.ok(!("error" in cap));
  if (!("error" in cap)) assert.ok((jsonOf(cap.bytes).nodes![1] as { extras: { kesherCollision: { halfHeight: number } } }).extras.kesherCollision.halfHeight >= 0);
});

test("a second run does not add collision to collision nodes; bad names and files are explained", async () => {
  const src = await meshGlb({ positions: CUBE_P, index: CUBE_I }, "Crate");
  const first = collisionGlb(api, glb, src, { engine: "unreal" });
  assert.ok(!("error" in first));
  if ("error" in first) return;
  assert.match((collisionGlb(api, glb, first.bytes, { engine: "unreal", mesh: "UBX_Crate_00" }) as { error: string }).error, /Nothing to add/);
  assert.match((collisionGlb(api, glb, src, { shape: "cone" }) as { error: string }).error, /shape must be/);
  assert.match((collisionGlb(api, glb, src, { engine: "x" }) as { error: string }).error, /engine must be/);
  assert.match((collisionGlb(api, glb, src, { mesh: "Nope" }) as { error: string }).error, /No mesh named/);
  assert.match((collisionGlb(api, glb, new Uint8Array(40), {}) as { error: string }).error, /not a GLB/);
});

test("an L shape with shape hulls becomes two UCX parts for Unreal, and an obox is a UBX", async () => {
  const l = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]].flatMap(([x, y]) => [x!, y!, 0, x!, y!, 1]);
  const file = await meshGlb({ positions: l, index: [0, 1, 2] }, "Pipe");
  const r = collisionGlb(api, glb, file, { shape: "hulls", engine: "unreal" });
  assert.ok(!("error" in r));
  assert.deepEqual(r.added.map((a) => a.node), ["UCX_Pipe_00", "UCX_Pipe_01"]);
  const ob = collisionGlb(api, glb, file, { shape: "obox", engine: "unreal" });
  assert.ok(!("error" in ob) && ob.added[0]!.node === "UBX_Pipe_00" && ob.added[0]!.shape === "obox");
});

test("a flat mesh asked for a hull is explained; auto gives it a box", async () => {
  const flat = await meshGlb({ positions: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], index: [0, 1, 2, 0, 2, 3] }, "Floor");
  assert.match((collisionGlb(api, glb, flat, { shape: "hull" }) as { error: string }).error, /flat/);
  const auto = collisionGlb(api, glb, flat, {});
  assert.ok(!("error" in auto) && auto.added[0]!.shape === "box");
});

test("model_collision writes a new file, never over a file, and is in the 3D area", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-col-"));
  try {
    await writeFile(join(ws, "crate.glb"), await meshGlb({ positions: CUBE_P, index: CUBE_I }, "Crate"));
    const tool = modelCollisionTool({ load: async () => ({ col: api, glb }) });
    const text = out(await tool.run({ glb: "crate.glb", engine: "unreal", shape: "box" }, { workspace: ws } as never));
    assert.match(text, /Added 1 collision shape: UBX_Crate_00 \(box\)\. Saved as crate\.collision\.glb/);
    assert.ok(glb.readGlb(await readFile(join(ws, "crate.collision.glb"))));
    assert.match(out(await tool.run({ glb: "crate.glb" }, { workspace: ws } as never)), /Could not write/);
    assert.match(out(await tool.run({ glb: "nope.glb" }, { workspace: ws } as never)), /Could not find/);
    assert.match(out(await tool.run({ glb: "crate.txt" }, { workspace: ws } as never)), /needs a \.glb/);
  } finally { await rm(ws, { recursive: true, force: true }); }
  assert.equal(groupOfTool("model_collision"), "bones");
  assert.ok(EXPOSURE_AREAS.find((a) => a.id === "3d")!.tools.test("model_collision"));
});
