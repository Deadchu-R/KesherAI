import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { lodGlb, modelLodTool, type LodApi } from "./model-lod-tool.js";
import { glbApi, meshGlb } from "./model-fixture.js";
import { groupOfTool } from "./chat-tool-groups.js";
import { EXPOSURE_AREAS } from "@kesher/shared";

const glb = await glbApi;
const api = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/lod.js")).href)) as LodApi;
const out = (r: unknown) => (r as { output: string }).output;

/** A flat 12 x 12 grid (288 triangles) as a GLB with a uv. */
async function gridGlb(name = "Floor"): Promise<Uint8Array> {
  const n = 12, positions: number[] = [], uv: number[] = [], index: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { positions.push(x / n, 0, z / n); uv.push(x / n, z / n); }
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1; index.push(a, c, b, b, c, d); }
  return meshGlb({ positions, index, uv }, name);
}
const trisOf = (bytes: Uint8Array, mesh: number) => {
  const back = glb.readGlb(bytes)!, json = back.json as unknown as Gltf;
  return json.meshes![mesh]!.primitives!.reduce((s, p) => s + (readAcc(json, back.bin, p.indices, "index") as Uint32Array).length / 3, 0);
};

test("the default set adds Name_LOD1..3 beside Name_LOD0 in the same place, each lighter", async () => {
  const src = await gridGlb(), copy = src.slice();
  const r = lodGlb(api, glb, src, {});
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.deepEqual(src, copy);
  const json = glb.readGlb(r.bytes)!.json as unknown as Gltf & { scenes: Array<{ nodes: number[] }> };
  assert.deepEqual(json.nodes!.map((n) => n.name), ["Floor_LOD0", "Floor_LOD1", "Floor_LOD2", "Floor_LOD3"]);
  assert.deepEqual(json.scenes[0]!.nodes, [0, 1, 2, 3]);
  const tris = [0, 1, 2, 3].map((i) => trisOf(r.bytes, json.nodes![i]!.mesh!));
  assert.equal(tris[0], 288);
  assert.ok(tris[1]! < tris[0]! && tris[2]! < tris[1]! && tris[3]! < tris[2]!, `${tris}`);
  assert.equal(r.levels.length, 3);
});

test("lodSet makes a 4-level set with falling triangle counts and Unity/Unreal names", async () => {
  const n = 12, positions: number[] = [], index: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) positions.push(x / n, 0, z / n);
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1; index.push(a, c, b, b, c, d); }
  const set = (api as unknown as { lodSet(m: unknown, base: string, r?: number[]): Array<{ level: number; name: string; ratio: number; triangles: number }> }).lodSet({ positions: new Float32Array(positions), index: new Uint32Array(index) }, "Rock_LOD2");
  assert.deepEqual(set.map((s) => s.name), ["Rock_LOD0", "Rock_LOD1", "Rock_LOD2", "Rock_LOD3"]);
  assert.deepEqual(set.map((s) => s.ratio), [1, 0.5, 0.25, 0.125]);
  assert.equal(set[0]!.triangles, 288);
  for (let i = 1; i < 4; i++) assert.ok(set[i]!.triangles < set[i - 1]!.triangles, `${set.map((s) => s.triangles)}`);
});

test("the set option gives LOD0..3 at 50, 25 and 12.5 %", async () => {
  const r = lodGlb(api, glb, await gridGlb(), { set: true });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.deepEqual(r.levels.map((l) => l.ratio), [0.5, 0.25, 0.125]);
  assert.deepEqual((glb.readGlb(r.bytes)!.json as unknown as Gltf).nodes!.map((x) => x.name), ["Floor_LOD0", "Floor_LOD1", "Floor_LOD2", "Floor_LOD3"]);
});

test("one ratio reduces in place; bad ratios, names and files are explained", async () => {
  const r = lodGlb(api, glb, await gridGlb(), { ratio: 0.25 });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  const json = glb.readGlb(r.bytes)!.json as unknown as Gltf;
  assert.equal(json.nodes!.length, 1);
  assert.ok(trisOf(r.bytes, 0) < 100);
  assert.match((lodGlb(api, glb, await gridGlb(), { ratio: 2 }) as { error: string }).error, /above 0 and below 1/);
  assert.match((lodGlb(api, glb, await gridGlb(), { ratios: [0.5, 0, 0.1] }) as { error: string }).error, /above 0/);
  assert.match((lodGlb(api, glb, await gridGlb(), { ratios: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4] }) as { error: string }).error, /At most 5/);
  assert.match((lodGlb(api, glb, await gridGlb(), { mesh: "Nope" }) as { error: string }).error, /No mesh named/);
  assert.match((lodGlb(api, glb, new Uint8Array(40), {}) as { error: string }).error, /not a GLB/);
});

test("an animated node is left alone and listed", async () => {
  const src = await gridGlb();
  const read = glb.readGlb(src)!, json = read.json as unknown as Gltf;
  json.animations = [{ channels: [{ target: { node: 0 } }] }];
  const r = lodGlb(api, glb, new Uint8Array(glb.writeGlb(json as never, read.bin)), {});
  assert.match((r as { error: string }).error, /Nothing to change.*animated/);
});

test("model_lod writes a new file, never over a file, and is in the 3D area", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-lod-"));
  try {
    await writeFile(join(ws, "floor.glb"), await gridGlb());
    const tool = modelLodTool({ load: async () => ({ lod: api, glb }) });
    const text = out(await tool.run({ glb: "floor.glb", ratios: [0.5, 0.2] }, { workspace: ws } as never));
    assert.match(text, /1 mesh \(288 triangles\): LOD1 50%: \d+ triangles, LOD2 20%: \d+ triangles\. Saved as floor\.lod\.glb/);
    assert.ok(glb.readGlb(await readFile(join(ws, "floor.lod.glb"))));
    assert.match(out(await tool.run({ glb: "floor.glb" }, { workspace: ws } as never)), /Could not write/);
    assert.match(out(await tool.run({ glb: "nope.glb" }, { workspace: ws } as never)), /Could not find/);
    assert.match(out(await tool.run({ glb: "floor.txt" }, { workspace: ws } as never)), /needs a \.glb/);
  } finally { await rm(ws, { recursive: true, force: true }); }
  assert.equal(groupOfTool("model_lod"), "bones");
  assert.ok(EXPOSURE_AREAS.find((a) => a.id === "3d")!.tools.test("model_lod"));
});
