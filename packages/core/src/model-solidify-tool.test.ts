import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { modelSolidifyTool, solidifyGlb, type SolidifyApi } from "./model-solidify-tool.js";
import { glbApi, meshGlb } from "./model-fixture.js";
import { groupOfTool } from "./chat-tool-groups.js";
import { EXPOSURE_AREAS } from "@kesher/shared";

const glb = await glbApi;
const api = (await import(pathToFileURL(join(import.meta.dirname, "../../../plugins/model-editor/ui/solidify.js")).href)) as SolidifyApi;
const out = (r: unknown) => (r as { output: string }).output;

/** A flat 2 x 2 grid (8 triangles) as a GLB with a uv. */
async function sheetGlb(name = "Leaf"): Promise<Uint8Array> {
  const n = 2, positions: number[] = [], uv: number[] = [], index: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) { positions.push(x / n, 0, z / n); uv.push(x / n, z / n); }
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) { const a = z * (n + 1) + x, b = a + 1, c = a + n + 1, d = c + 1; index.push(a, c, b, b, c, d); }
  return meshGlb({ positions, index, uv }, name);
}
const trisOf = (bytes: Uint8Array) => {
  const back = glb.readGlb(bytes)!, json = back.json as unknown as Gltf;
  return json.meshes![0]!.primitives!.reduce((s, p) => s + (readAcc(json, back.bin, p.indices, "index") as Uint32Array).length / 3, 0);
};

test("a sheet gets a wall thickness in place: two skins and walls on its eight open edges", async () => {
  const src = await sheetGlb(), copy = src.slice();
  const r = solidifyGlb(api, glb, src, { thickness: 0.05 });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.deepEqual(src, copy);
  assert.equal(r.trisBefore, 8);
  assert.equal(r.borders, 8);
  assert.equal(r.trisAfter, 8 * 2 + 8 * 2);
  assert.equal(trisOf(r.bytes), 32);
  const json = glb.readGlb(r.bytes)!.json as unknown as Gltf;
  assert.equal(json.nodes!.length, 1, "the same node, changed in place");
});

test("bad thickness, names and files are explained; an animated mesh is left alone and listed", async () => {
  assert.match((solidifyGlb(api, glb, await sheetGlb(), { thickness: 0 }) as { error: string }).error, /above 0/);
  assert.match((solidifyGlb(api, glb, await sheetGlb(), { thickness: NaN }) as { error: string }).error, /above 0/);
  assert.match((solidifyGlb(api, glb, await sheetGlb(), { thickness: 1, mesh: "Nope" }) as { error: string }).error, /No mesh named/);
  assert.match((solidifyGlb(api, glb, new Uint8Array(40), { thickness: 1 }) as { error: string }).error, /not a GLB/);
  const read = glb.readGlb(await sheetGlb())!, json = read.json as unknown as Gltf;
  json.animations = [{ channels: [{ target: { node: 0 } }] }];
  const r = solidifyGlb(api, glb, new Uint8Array(glb.writeGlb(json as never, read.bin)), { thickness: 0.1 });
  assert.match((r as { error: string }).error, /Nothing to change.*animated/);
});

test("model_solidify writes a new file, never over a file, and is in the 3D area", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-solid-"));
  try {
    await writeFile(join(ws, "leaf.glb"), await sheetGlb());
    const tool = modelSolidifyTool({ load: async () => ({ solidify: api, glb }) });
    const text = out(await tool.run({ glb: "leaf.glb", thickness: 0.02, outward: true }, { workspace: ws } as never));
    assert.match(text, /1 mesh given a thickness of 0\.02 \(8 → 32 triangles, 8 open edges closed with walls\)\. Saved as leaf\.solid\.glb/);
    assert.ok(glb.readGlb(await readFile(join(ws, "leaf.solid.glb"))));
    assert.match(out(await tool.run({ glb: "leaf.glb", thickness: 0.02 }, { workspace: ws } as never)), /Could not write/);
    assert.match(out(await tool.run({ glb: "nope.glb", thickness: 1 }, { workspace: ws } as never)), /Could not find/);
    assert.match(out(await tool.run({ glb: "leaf.glb", thickness: -1, out: "x.glb" }, { workspace: ws } as never)), /above 0/);
  } finally { await rm(ws, { recursive: true, force: true }); }
  assert.equal(groupOfTool("model_solidify"), "bones");
  assert.ok(EXPOSURE_AREAS.find((a) => a.id === "3d")!.tools.test("model_solidify"));
});
