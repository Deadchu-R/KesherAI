import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadSkin } from "./model-bones-tool.js";
import { readAcc, type Gltf } from "./model-subdivide-tool.js";
import { modelUvTool, uvGlb, type UvApi } from "./model-uv-tool.js";
import { groupOfTool } from "./chat-tool-groups.js";
import { EXPOSURE_AREAS } from "@kesher/shared";

const dir = join(import.meta.dirname, "../../../plugins/model-editor/ui");
const glb = await loadSkin(join(dir, "skin.js"));
const uv = (await import(pathToFileURL(join(dir, "uv-project.js")).href)) as UvApi;
const out = (r: unknown) => (r as { output: string }).output;

const P = [0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1];
const I = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 2,3,7, 2,7,6, 0,4,7, 0,7,3, 1,2,6, 1,6,5];

/** A cube GLB with a normal, a tangent and four joint ids per corner, so copying them along can be checked. */
function cubeGlb(extra: Record<string, unknown> = {}): Uint8Array {
  const pos = new Float32Array(P), idx = new Uint16Array(I), nrm = new Float32Array(P.map((v) => (v ? 0.577 : -0.577)));
  const tan = new Float32Array(8 * 4).fill(1), joints = new Uint8Array(8 * 4).map((_, i) => 10 + Math.floor(i / 4));
  const parts = [pos, idx, nrm, tan, joints];
  const offsets: number[] = [];
  let total = 0;
  for (const p of parts) { offsets.push(total); total += (p.byteLength + 3) & ~3; }
  const bin = new Uint8Array(total);
  parts.forEach((p, i) => bin.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), offsets[i]));
  const json = {
    asset: { version: "2.0" }, scenes: [{ nodes: [0] }], scene: 0,
    nodes: [{ name: "Box", mesh: 0 }],
    meshes: [{ name: "BoxMesh", primitives: [{ attributes: { POSITION: 0, NORMAL: 2, TANGENT: 3, JOINTS_0: 4 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 8, type: "VEC3" },
      { bufferView: 3, componentType: 5126, count: 8, type: "VEC4" },
      { bufferView: 4, componentType: 5121, count: 8, type: "VEC4" },
    ],
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: offsets[i], byteLength: p.byteLength })),
    buffers: [{ byteLength: bin.length }], ...extra,
  };
  return new Uint8Array(glb.writeGlb(json, bin));
}

test("box projection writes uv, copies shared corners with their normals and joints, drops tangents, keeps the shape", () => {
  const r = uvGlb(uv, glb, cubeGlb(), { mode: "box" });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.primitives, 1);
  assert.equal(r.triangles, 12);
  assert.equal(r.mirrored, 0);
  assert.equal(r.copiedCorners, 24 - 8);
  assert.ok(r.dropped.some((d) => d.startsWith("TANGENT")));
  const back = glb.readGlb(r.bytes)!, json = back.json as unknown as Gltf, prim = json.meshes![0]!.primitives![0]!;
  assert.deepEqual(Object.keys(prim.attributes!).sort(), ["JOINTS_0", "NORMAL", "POSITION", "TEXCOORD_0"]);
  const pos = readAcc(json, back.bin, prim.attributes!.POSITION, "float") as Float32Array;
  const texc = readAcc(json, back.bin, prim.attributes!.TEXCOORD_0, "float") as Float32Array;
  const nrm = readAcc(json, back.bin, prim.attributes!.NORMAL, "float") as Float32Array;
  const idx = readAcc(json, back.bin, prim.indices, "index") as Uint32Array;
  const jv = json.bufferViews![json.accessors![prim.attributes!.JOINTS_0!]!.bufferView!]!;
  const joints = back.bin.subarray(jv.byteOffset ?? 0, (jv.byteOffset ?? 0) + (jv.byteLength ?? 0)); // four bytes per corner
  assert.equal(pos.length / 3, 24);
  assert.equal(texc.length / 2, 24);
  assert.equal(nrm.length, pos.length);
  assert.equal(idx.length, 36);
  // each new corner has the original corner's place and normal
  for (let i = 0; i < 24; i++) {
    const at = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]].map(Number), o = P.findIndex((_, k) => k % 3 === 0 && P[k] === at[0] && P[k + 1] === at[1] && P[k + 2] === at[2]) / 3;
    assert.ok(o >= 0);
    assert.ok(Math.abs(nrm[i * 3]! - (P[o * 3] ? 0.577 : -0.577)) < 1e-6);
    assert.equal(joints[i * 4], 10 + o, `the joint ids went along with the corner (new ${i}, was ${o}, got ${joints[i * 4]})`);
  }
  // joints are byte copies: the joint id of a corner (10 + original index / 1) is carried along
  const jacc = json.accessors![prim.attributes!.JOINTS_0!]!;
  assert.equal(jacc.componentType, 5121);
  assert.equal(jacc.count, 24);
  assert.equal(json.accessors![prim.attributes!.POSITION!]!.type, "VEC3");
  assert.deepEqual((json.accessors![prim.attributes!.POSITION!] as unknown as { max: number[] }).max, [1, 1, 1], "the box of the accessor is kept");
  assert.ok(Array.from(texc).every((v) => v >= 0 && v <= 1));
});

test("the original bytes are not touched and a second projection can run on the result", () => {
  const src = cubeGlb(), copy = src.slice();
  const first = uvGlb(uv, glb, src, { mode: "planar", axis: "z" });
  assert.deepEqual(src, copy);
  assert.ok(!("error" in first));
  if ("error" in first) return;
  const second = uvGlb(uv, glb, first.bytes, { mode: "cylindrical" });
  assert.ok(!("error" in second));
});

test("planar says how many triangles face away; a bad mode, axis, name or file is explained", () => {
  const r = uvGlb(uv, glb, cubeGlb(), { mode: "planar", axis: "z" });
  assert.ok(!("error" in r) && r.mirrored === 2);
  assert.match((uvGlb(uv, glb, cubeGlb(), { mode: "sphere" }) as { error: string }).error, /mode must be/);
  assert.match((uvGlb(uv, glb, cubeGlb(), { mode: "box", axis: "w" }) as { error: string }).error, /axis must be/);
  assert.match((uvGlb(uv, glb, cubeGlb(), { mode: "box", mesh: "Nope" }) as { error: string }).error, /No mesh named/);
  assert.match((uvGlb(uv, glb, new Uint8Array(40), { mode: "box" }) as { error: string }).error, /not a GLB/);
});

test("a morphing mesh is left alone and listed", () => {
  const bytes = cubeGlb();
  const read = glb.readGlb(bytes)!, json = read.json as unknown as Gltf;
  (json.meshes![0]!.primitives![0] as { targets?: unknown[] }).targets = [{ POSITION: 0 }];
  const r = uvGlb(uv, glb, new Uint8Array(glb.writeGlb(json, read.bin)), { mode: "box" });
  assert.match((r as { error: string }).error, /Nothing to change.*morphing/);
});

test("model_uv writes a new file beside the original, never over a file, and says what it did", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-uv-"));
  try {
    await writeFile(join(ws, "box.glb"), cubeGlb());
    const tool = modelUvTool({ load: async () => ({ uv, glb }) });
    const text = out(await tool.run({ glb: "box.glb", mode: "box", tile: 0.5 }, { workspace: ws } as never));
    assert.match(text, /Projected box UVs on 1 mesh part \(12 triangles, 16 corners copied at the seams\)\. Saved as box\.uv\.glb/);
    const made = glb.readGlb(await readFile(join(ws, "box.uv.glb")))!;
    assert.ok(made.json);
    assert.match(out(await tool.run({ glb: "box.glb", mode: "box" }, { workspace: ws } as never)), /Could not write/);
    assert.match(out(await tool.run({ glb: "nope.glb", mode: "box" }, { workspace: ws } as never)), /Could not find/);
    assert.match(out(await tool.run({ glb: "box.glb", mode: "x" }, { workspace: ws } as never)), /mode must be/);
    assert.match(out(await tool.run({ glb: "box.txt", mode: "box" }, { workspace: ws } as never)), /needs a \.glb/);
  } finally { await rm(ws, { recursive: true, force: true }); }
});

test("model_uv is in the bones group and the connector's 3D area, with the text updated", () => {
  assert.equal(groupOfTool("model_uv"), "bones");
  const area = EXPOSURE_AREAS.find((a) => a.id === "3d")!;
  assert.ok(area.tools.test("model_uv"));
  assert.match(area.about, /origin/);
  assert.match(area.about, /UV/);
});

test("pack after a box projection puts the six islands inside 0-1 and says so; pack with tile is refused", () => {
  const r = uvGlb(uv, glb, cubeGlb(), { mode: "box", pack: true });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  assert.equal(r.islands, 6);
  const back = glb.readGlb(r.bytes)!, json = back.json as unknown as Gltf, prim = json.meshes![0]!.primitives![0]!;
  const texc = readAcc(json, back.bin, prim.attributes!.TEXCOORD_0, "float") as Float32Array;
  assert.ok(Math.min(...texc) >= -1e-6 && Math.max(...texc) <= 1 + 1e-6);
  assert.ok((r.used ?? 0) > 0.3);
  assert.match((uvGlb(uv, glb, cubeGlb(), { mode: "box", pack: true, tile: 0.5 }) as { error: string }).error, /do not go together/);
});

test("mode pack on a file that has UVs only moves them (corners, normals and indices stay) and drops the tangent; no UVs is explained", async () => {
  const projected = uvGlb(uv, glb, cubeGlb(), { mode: "box" });
  assert.ok(!("error" in projected));
  if ("error" in projected) return;
  const r = uvGlb(uv, glb, projected.bytes, { mode: "pack", padding: 0.02 });
  assert.ok(!("error" in r));
  if ("error" in r) return;
  const a = glb.readGlb(projected.bytes)!, b = glb.readGlb(r.bytes)!;
  const pa = (a.json as unknown as Gltf).meshes![0]!.primitives![0]!, pb = (b.json as unknown as Gltf).meshes![0]!.primitives![0]!;
  assert.deepEqual(readAcc(a.json as unknown as Gltf, a.bin, pa.attributes!.POSITION, "float"), readAcc(b.json as unknown as Gltf, b.bin, pb.attributes!.POSITION, "float"));
  assert.equal(pa.indices, pb.indices);
  assert.equal(r.islands, 6);
  const none = uvGlb(uv, glb, cubeGlb(), { mode: "pack" });
  assert.ok("error" in none && /no UVs to pack/.test(none.error));
  const text = out(await modelUvTool({ load: async () => ({ uv, glb }) }).run({ glb: "p.glb", mode: "pack" }, { workspace: "/nonexistent-for-test" } as never));
  assert.ok(text.length > 0);
});

const QUAD = { positions: new Float32Array([0,0,1, 1,0,1, 1,1,1, 0,1,1]), index: new Uint32Array([0,1,2, 0,2,3]) };
const uvAt = (r: { uv: Float32Array; remap: Uint32Array }, orig: number) => { const i = Array.from(r.remap).indexOf(orig); return [r.uv[i * 2]!, r.uv[i * 2 + 1]!]; };

test("view projection: a quad facing the view fills 0-1, a turned view rotates it, back faces are skipped, old modes are unchanged", () => {
  assert.ok(uv.MODES.includes("view"));
  const r = uv.projectUV(QUAD, "view", { dir: [0, 0, -1], up: [0, 1, 0] });
  assert.equal(r.skipped, 0);
  assert.deepEqual([0, 1, 2, 3].map((i) => uvAt(r, i)), [[0, 1], [1, 1], [1, 0], [0, 0]]);
  assert.equal(uv.uvStats(r.uv, r.index).mirrored, 0);
  // up = +x turns the picture a quarter.
  const t = uv.projectUV(QUAD, "view", { dir: [0, 0, -1], up: [1, 0, 0] });
  const near = (a: number[], b: number[]) => a.every((v, k) => Math.abs(v - b[k]!) < 1e-6);
  assert.ok([[1, 1], [1, 0], [0, 0], [0, 1]].every((e, i) => near(uvAt(t, i), e)));
  assert.equal(uv.uvStats(t.uv, t.index).mirrored, 0);
  // A view matrix (identity looks along -z with y up) gives the same as dir/up.
  const id = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  const m = uv.projectUV(QUAD, "view", { matrix: id } as never);
  assert.deepEqual(Array.from(m.uv), Array.from(r.uv));
  // The cube seen along -z: only the +z face (2 triangles) is laid out; the rest is skipped at 0,0.
  const cube = { positions: new Float32Array(P), index: new Uint32Array(I) };
  const c = uv.projectUV(cube, "view", { dir: [0, 0, -1] });
  assert.equal(c.skipped, 10);
  assert.deepEqual(uvAt(c, 4), [0, 1]);
  assert.deepEqual(uvAt(c, 6), [1, 0]);
  // Looking at the quad from behind shows only back faces.
  assert.equal(uv.projectUV(QUAD, "view", { dir: [0, 0, 1] }).skipped, 2);
  assert.throws(() => uv.projectUV(QUAD, "view", {}), /dir/);
  // Old modes do not report skipped and keep their output.
  assert.equal(uv.projectUV(QUAD, "box").skipped, undefined);
  const planar = uv.projectUV(QUAD, "planar", { axis: "z" });
  assert.equal(planar.skipped, undefined);
  assert.deepEqual(Array.from(planar.uv), [0, 1, 1, 1, 1, 0, 0, 0]);
});
