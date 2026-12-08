import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyBoneOps, loadSkin, modelBonesTool, readMeshPositions, rigName } from "./model-bones-tool.js";

const api = await loadSkin(join(import.meta.dirname, "../../../plugins/model-editor/ui/skin.js"));
const out = (r: unknown) => (r as { output: string });

/** A GLB with one mesh node named "Arm" holding the given float positions (no indices; the tool reads only positions). */
function glbOf(positions: number[], node: Record<string, unknown> = {}): Uint8Array {
  const bin = new Uint8Array(new Float32Array(positions).buffer);
  const json = { asset: { version: "2.0" }, nodes: [{ name: "Arm", mesh: 0, ...node }], meshes: [{ name: "ArmMesh", primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3" }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }], buffers: [{ byteLength: bin.length }] };
  return new Uint8Array(api.writeGlb(json, bin));
}

test("rig names are cleaned", () => {
  assert.equal(rigName("../x y"), "xy");
  assert.equal(rigName(""), "Rig");
  assert.equal(rigName("nul"), "nul_");
});

test("add, child, set, parent and remove change the rig; a bad op is skipped, the rest run", () => {
  const r = applyBoneOps(api, [], [
    { op: "add", id: "spine", head: [0, 0, 0], tail: [0, 1, 0], radius: 0.2 },
    { op: "child", parent: "spine", id: "neck" },
    { op: "child", parent: "ghost" },
    { op: "add", id: "spine", head: [0, 0, 0], tail: [0, 1, 0] },
    { op: "add", head: [1, 0, 0] },
    { op: "child", parent: "neck", tail: [0, 3.5, 0] },
    { op: "set", bone: "spine", radius: 0.3 },
    { op: "parent", bone: "spine", parent: "neck" },
    { op: "nope" },
  ]);
  assert.equal(r.applied, 4);
  assert.equal(r.skipped.length, 5);
  assert.match(r.skipped.join("|"), /would make a loop/);
  const neck = r.bones.find((b) => b.id === "neck")!;
  assert.deepEqual(neck.head, [0, 1, 0]); // starts at the parent's tail
  assert.deepEqual(neck.tail, [0, 2, 0]); // goes on the same way
  assert.equal(neck.radius, 0.2);
  assert.equal(r.bones.find((b) => b.id === "spine")!.radius, 0.3);
  const gone = applyBoneOps(api, r.bones, [{ op: "remove", bone: "neck" }]);
  assert.equal(gone.bones.find((b) => b.parent === "neck"), undefined); // the child moved up to neck's parent
  assert.equal(gone.bones.find((b) => b.id === "bone 3")?.parent, "spine");
});

test("mirror adds the other side once and says so when there is nothing to mirror", () => {
  const rig = [{ op: "add", id: "arm.L", head: [1, 0, 0], tail: [2, 0, 0] }, { op: "child", parent: "arm.L", id: "hand.L" }, { op: "mirror" }];
  const r = applyBoneOps(api, [], rig);
  assert.deepEqual(r.bones.map((b) => b.id), ["arm.L", "hand.L", "arm.R", "hand.R"]);
  assert.equal(r.bones[3]!.parent, "arm.R");
  assert.match(applyBoneOps(api, r.bones, [{ op: "mirror", axis: "x" }]).skipped.join(), /nothing to mirror/);
});

test("the tool keeps a rig under its name, and a later call continues it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-bones-"));
  try {
    const tool = modelBonesTool({ load: async () => api, dir: join(dir, "rigs") });
    const ctx = { workspace: dir } as never;
    const a = out(await tool.run({ name: "Hero", ops: [{ op: "add", id: "a", head: [0, 0, 0], tail: [0, 1, 0] }] }, ctx));
    assert.match(a.output, /1 of 1 operations applied/);
    const b = out(await tool.run({ name: "Hero", ops: [{ op: "child", parent: "a", id: "b" }] }, ctx));
    assert.match(b.output, /2 bones/);
    assert.equal(JSON.parse(await readFile(join(dir, "rigs", "Hero.bones.json"), "utf8")).length, 2);
    assert.match(out(await tool.run({ name: "Hero", reset: true }, ctx)).output, /0 bones/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a mesh of a GLB is read in the model's frame and skinned to the rig", async () => {
  const m = readMeshPositions(api, glbOf([0, 0, 0, 0, 1, 0], { translation: [0, 5, 0] }));
  assert.ok(!("error" in m));
  assert.deepEqual(Array.from((m as { positions: Float32Array }).positions), [0, 5, 0, 0, 6, 0]);
  assert.ok("error" in readMeshPositions(api, glbOf([0, 0, 0]), "Leg"));
  assert.ok("error" in readMeshPositions(api, new Uint8Array(30)));

  const dir = await mkdtemp(join(tmpdir(), "kesher-bones-"));
  try {
    await writeFile(join(dir, "arm.glb"), glbOf([0, 0.5, 0, 0, 1.5, 0, 9, 9, 9]));
    const tool = modelBonesTool({ load: async () => api, dir: join(dir, "rigs") });
    const ctx = { workspace: dir } as never;
    const ops = [{ op: "add", id: "u", head: [0, 0, 0], tail: [0, 1, 0], radius: 0.2 }, { op: "child", parent: "u", id: "l" }];
    const r = out(await tool.run({ name: "Arm", ops, skin: { glb: "arm.glb", mesh: "Arm" } }, ctx));
    assert.match(r.output, /Skinned "Arm": 3 vertices, 2 of 2 bones/);
    assert.match(r.output, /1 vertices outside/);
    // The skinned copy is written beside the original: joints, weights, a skin, the joint nodes; the original is untouched.
    assert.match(r.output, /Written as arm\.skinned\.glb/);
    const back = api.readGlb(await readFile(join(dir, "arm.skinned.glb")))!;
    const prim = back.json.meshes![0]!.primitives![0]!;
    assert.ok(prim.attributes!.JOINTS_0 !== undefined && prim.attributes!.WEIGHTS_0 !== undefined);
    assert.equal(back.json.skins![0]!.joints.length, 2);
    assert.equal(back.json.nodes!.length, 3); // the mesh plus two joints
    assert.equal(back.json.accessors![prim.attributes!.WEIGHTS_0!]!.count, 3);
    assert.equal(back.json.buffers![0]!.byteLength, back.bin.length);
    assert.equal(api.readGlb(await readFile(join(dir, "arm.glb")))!.json.skins, undefined);
    // Skinning the copy again is refused; `out` picks the name; it never overwrites the source.
    assert.match(out(await tool.run({ name: "Arm", skin: { glb: "arm.skinned.glb", out: "again.glb" } }, ctx)).output, /already skinned/);
    assert.match(out(await tool.run({ name: "Arm", skin: { glb: "arm.glb", out: "arm.glb" } }, ctx)).output, /Could not write/);
    assert.match(out(await tool.run({ name: "Arm", skin: { glb: "arm.glb", out: "../x.glb" } }, ctx)).output, /Could not write/);
    assert.match(out(await tool.run({ name: "Arm", skin: { glb: "arm.glb", out: "sub/legs.glb" } }, ctx)).output, /Written as sub\/legs\.glb/);
    // Outside the chat's folder, and not a GLB: refused, nothing read.
    assert.match(out(await tool.run({ name: "Arm", skin: { glb: "../../etc/passwd.glb" } }, ctx)).output, /Could not find/);
    assert.match(out(await tool.run({ name: "Arm", skin: { glb: "arm.txt" } }, ctx)).output, /needs a \.glb/);
    assert.match(out(await tool.run({ name: "Empty", skin: { glb: "arm.glb" } }, ctx)).output, /no bones/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
