import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { addSkinToGlb, boneBranch, bonePoses, cleanBones, mirrorBones, removeBoneKeepChildren, setBoneParent, worldPoses, poseSkin, distToSegment, inverseBindMatrices, readGlb, writeGlb, envelopeWeight, poseVertex, skinSummary, skinWeights } from "../../../plugins/model-editor/ui/skin.js";
// @ts-expect-error: same
import { eulerToQuat } from "../../../plugins/model-editor/ui/animation.js";

const arm = () => cleanBones([
  { id: "upper", head: [0, 0, 0], tail: [0, 1, 0], radius: 0.2, falloff: 1 },
  { id: "lower", head: [0, 1, 0], tail: [0, 2, 0], radius: 0.2, falloff: 1 },
]);

test("cleanBones drops bad, repeated and over-limit entries and clamps the numbers", () => {
  const b = cleanBones([{ id: "a", head: [0, 0, 0], tail: [0, 1, 0], radius: -3, falloff: 99 }, { id: "a", head: [1, 1, 1], tail: [2, 2, 2] }, { id: "", head: [0, 0, 0], tail: [1, 1, 1] }, { id: "c", head: [0, 0] , tail: [1, 1, 1] }, null, 7, { id: "d", head: ["x", NaN, 2], tail: [0, 0, 0] }]);
  assert.deepEqual(b.map((x: { id: string }) => x.id), ["a", "d"]);
  assert.equal(b[0].radius, 1e-4);
  assert.equal(b[0].falloff, 10);
  assert.deepEqual(b[1].head, [0, 0, 2]);
  assert.deepEqual(cleanBones("nope"), []);
  assert.equal(cleanBones([{ id: "x".repeat(200), head: [0, 0, 0], tail: [0, 1, 0] }])[0].id.length, 60);
  assert.equal(cleanBones(Array.from({ length: 900 }, (_, i) => ({ id: `b${i}`, head: [0, 0, 0], tail: [0, 1, 0] }))).length, 128);
});

test("distance to a segment: along it, past its ends, and for a zero-length bone", () => {
  assert.equal(distToSegment([1, 0.5, 0], [0, 0, 0], [0, 1, 0]), 1);
  assert.equal(distToSegment([0, 3, 0], [0, 0, 0], [0, 1, 0]), 2);
  assert.equal(distToSegment([3, 4, 0], [0, 0, 0], [0, 0, 0]), 5);
});

test("the envelope is 1 inside the radius, fades smoothly and is 0 past the fade", () => {
  const [b] = arm();
  assert.equal(envelopeWeight(b, [0.1, 0.5, 0]), 1);
  assert.equal(envelopeWeight(b, [0.2, 0.5, 0]), 1);
  assert.ok(Math.abs(envelopeWeight(b, [0.3, 0.5, 0]) - 0.5) < 1e-9); // halfway through the fade
  assert.equal(envelopeWeight(b, [0.4, 0.5, 0]), 0);
  assert.equal(envelopeWeight(b, [5, 5, 5]), 0);
});

test("weights add up to 1, blend at a joint and keep the four strongest", () => {
  const bones = arm();
  const s = skinWeights(bones, [0.1, 0.5, 0, /* at the joint, a little to one side */ 0.3, 1, 0, 0.1, 1.9, 0]);
  assert.equal(s.vertices, 3);
  assert.deepEqual(Array.from(s.weights.slice(0, 4)), [1, 0, 0, 0]);
  assert.equal(s.joints[0], 0);
  assert.ok(Math.abs(s.weights[4] + s.weights[5] - 1) < 1e-6 && s.weights[4] > 0.4 && s.weights[5] > 0.4);
  assert.equal(s.joints[8], 1);
  const many = cleanBones(Array.from({ length: 7 }, (_, i) => ({ id: `b${i}`, head: [0, 0, 0], tail: [0, 1, 0], radius: 0.3 + i * 0.01, falloff: 5 })));
  const m = skinWeights(many, [0.5, 0.5, 0]);
  const used = Array.from(m.weights).filter((w: number) => w > 0).length;
  assert.equal(used, 4);
  assert.ok(Math.abs(Array.from(m.weights as Float32Array).reduce((a, b) => a + b, 0) - 1) < 1e-6);
});

test("a vertex outside every envelope goes to its nearest bone; no bones gives no skin", () => {
  const s = skinWeights(arm(), [0, 6, 0, 0, -3, 0]);
  assert.equal(s.fallback, 2);
  assert.deepEqual([s.joints[0], s.weights[0], s.joints[4], s.weights[4]], [1, 1, 0, 1]);
  assert.equal(skinWeights([], [0, 0, 0]).fallback, 1);
  assert.equal(skinWeights(arm(), []).vertices, 0);
});

test("posing: a turn about the bone head carries its vertices, a joint vertex goes halfway, rest stays", () => {
  const bones = arm();
  const s = skinWeights(bones, [0.1, 1.5, 0, 0.3, 1, 0]);
  const quarter = eulerToQuat([0, 0, 90]); // 90 degrees about Z: +Y turns to -X
  const poses = [undefined, { q: quarter }];
  const at = (v: number, p: number[]) => poseVertex(p, Array.from(s.joints.slice(v * 4, v * 4 + 4)), Array.from(s.weights.slice(v * 4, v * 4 + 4)), bones, poses);
  const moved = at(0, [0.1, 1.5, 0]); // wholly the lower bone: (0.1, 0.5) about its head (0, 1) becomes (-0.5, 1.1)
  assert.ok(Math.abs(moved[0] - -0.5) < 1e-6 && Math.abs(moved[1] - 1.1) < 1e-6, `${moved}`);
  const joint = at(1, [0.3, 1, 0]); // shared by both bones: halfway between rest and the turned point
  assert.ok(Math.abs(joint[0] - 0.15) < 1e-6 && Math.abs(joint[1] - 1.15) < 1e-6, `${joint}`);
  assert.deepEqual(poseVertex([1, 2, 3], [0, 0, 0, 0], [1, 0, 0, 0], bones, []), [1, 2, 3]);
});

test("skinSummary counts the bones used and the fallbacks", () => {
  const s = skinWeights(arm(), [0, 0.5, 0, 0, 9, 0]);
  assert.deepEqual(skinSummary(s, 2), { vertices: 2, bonesUsed: 2, bones: 2, fallback: 1 });
});

// ---------- GLB export: the skin is written as joints, inverse bind matrices and a skeleton, and read back ----------
// A one-triangle GLB the way the exporter writes it: positions, JOINTS_0 / WEIGHTS_0, one mesh node under one root node.
function triangleGlb(mesh: Record<string, unknown>) {
  const bin = new Uint8Array(36);
  const dv = new DataView(bin.buffer);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => dv.setFloat32(i * 4, v, true));
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "model", children: [1] }, { name: "part", mesh: 0, ...mesh }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
  };
  return { glb: writeGlb(json, bin), json };
}
const floats = (bin: Uint8Array, at: number, n: number) => Array.from(new Float32Array(bin.slice(at, at + n * 4).buffer));
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

test("addSkinToGlb writes joint nodes, a skin with inverse bind matrices and the skeleton, readable again", () => {
  const { glb } = triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } });
  const out = addSkinToGlb(glb, arm()) as ArrayBuffer;
  const back = readGlb(out)!;
  assert.equal(out.byteLength % 4, 0);
  assert.equal(back.bin.length, back.json.buffers[0].byteLength);
  // The old data is untouched.
  assert.deepEqual(floats(back.bin, 0, 9), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  // Two joint nodes at the bones' heads under the one root node.
  const [j0, j1] = back.json.nodes.filter((n: { extras?: { kesherBone?: boolean } }) => n.extras?.kesherBone);
  assert.deepEqual([j0.name, j0.translation, j1.name, j1.translation], ["upper", [0, 0, 0], "lower", [0, 1, 0]]);
  assert.deepEqual(back.json.nodes[0].children, [1, 2, 3]);
  // The skin: joints, the skeleton root and the mesh node pointing at it.
  assert.equal(back.json.skins.length, 1);
  const skin = back.json.skins[0];
  assert.deepEqual(skin.joints, [2, 3]);
  assert.equal(skin.skeleton, 0);
  assert.equal(back.json.nodes[1].skin, 0);
  assert.deepEqual(back.json.nodes[1].extras, { kesherSkin: true });
  // Its matrices: the inverse of a move to each head (identity mesh matrix).
  const acc = back.json.accessors[skin.inverseBindMatrices], view = back.json.bufferViews[acc.bufferView];
  assert.deepEqual([acc.type, acc.componentType, acc.count, view.byteOffset % 4], ["MAT4", 5126, 2, 0]);
  const ibm = floats(back.bin, view.byteOffset, 32);
  assert.deepEqual(ibm.slice(0, 16), IDENTITY);
  assert.deepEqual(ibm.slice(16, 32), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]);
});

test("the mesh's own place in the model is folded into the inverse bind matrices", () => {
  const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 4, 1]; // the mesh is 2, 3, 4 from the model's origin
  const ibm = inverseBindMatrices(arm(), moved);
  assert.deepEqual(Array.from(ibm.slice(12, 16)), [2, 3, 4, 1]);
  assert.deepEqual(Array.from(ibm.slice(28, 32)), [2, 2, 4, 1]); // lower bone's head is at y = 1
});

test("meshes with the same matrix share a skin, others get their own; unmarked ones are left alone", () => {
  const { json } = triangleGlb({});
  json.nodes.push({ name: "b", mesh: 0, extras: { kesherSkin: { m: IDENTITY } } }, { name: "c", mesh: 0, extras: { kesherSkin: { m: [...IDENTITY.slice(0, 12), 1, 0, 0, 1] } } }, { name: "d", mesh: 0, extras: { kesherSkin: { m: IDENTITY } } });
  json.nodes[0].children.push(2, 3, 4);
  const out = readGlb(addSkinToGlb(writeGlb(json, new Uint8Array(36)), arm()))!;
  assert.equal(out.json.skins.length, 2);
  assert.deepEqual(out.json.nodes.slice(1, 5).map((n: { skin?: number }) => n.skin), [undefined, 0, 1, 0]);
});

test("nothing to do: no bones, no marked mesh, or not a GLB", () => {
  const marked = triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } }).glb, plain = triangleGlb({}).glb;
  assert.equal(addSkinToGlb(marked, []), marked);
  assert.equal(addSkinToGlb(plain, arm()), plain);
  const junk = new Uint8Array([1, 2, 3]);
  assert.equal(addSkinToGlb(junk, arm()), junk);
  assert.equal(readGlb(new Uint8Array(40)), null);
});

test("several roots: the joints join the scene itself and no skeleton is named", () => {
  const { json } = triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } });
  json.scenes[0].nodes = [0, 1]; json.nodes[0].children = [];
  const out = readGlb(addSkinToGlb(writeGlb(json, new Uint8Array(36)), arm()))!;
  assert.deepEqual(out.json.scenes[0].nodes, [0, 1, 2, 3]);
  assert.equal(out.json.skins[0].skeleton, undefined);
});

// ---------- bone animation: keys on a bone, the pose at a time, a posed mesh, and the clip written in the GLB ----------
const bend = () => cleanBones([
  { id: "upper", head: [0, 0, 0], tail: [0, 1, 0], radius: 0.2, anim: [{ t: 0, r: [0, 0, 0] }, { t: 1, r: [0, 0, 90], e: "linear" }, { t: "x" }] },
  { id: "lower", head: [0, 1, 0], tail: [0, 2, 0], radius: 0.2 },
]);

test("a bone keeps its cleaned keys, and none when it has none", () => {
  const [a, b] = bend();
  assert.deepEqual(a.anim.map((k: { t: number }) => k.t), [0, 1]);
  assert.equal("anim" in b, false);
  assert.equal("anim" in cleanBones([{ id: "q", head: [0, 0, 0], tail: [0, 1, 0], anim: "junk" }])[0], false);
});

test("bonePoses: the turn and move at a time, rest for a bone without keys", () => {
  const poses = bonePoses(bend(), 0.5);
  assert.equal(poses[1], undefined);
  const q = eulerToQuat([0, 0, 45]);
  poses[0].q.forEach((v: number, i: number) => assert.ok(Math.abs(v - q[i]) < 1e-9));
  assert.deepEqual(poses[0].t, [0, 0, 0]);
});

test("poseSkin turns a mesh with its bones (like poseVertex) and leaves the input alone", () => {
  const bones = bend(), rest = new Float32Array([1, 0, 0, 0, 2, 0]);
  const sk = skinWeights(bones, rest);
  const posed = poseSkin(rest, sk.joints, sk.weights, bones, bonePoses(bones, 1));
  // The first point is on the upper bone: a quarter turn about z takes (1, 0, 0) to (0, 1, 0). The second is weighted by both bones.
  assert.ok(Math.abs(posed[0]) < 1e-5 && Math.abs(posed[1] - 1) < 1e-5);
  assert.deepEqual(Array.from(rest), [1, 0, 0, 0, 2, 0]);
  assert.deepEqual(Array.from(poseSkin(rest, sk.joints, sk.weights, bones, [])), Array.from(rest));
});

test("the GLB gets the bones' animation: shared times, a translation and a rotation per animated bone, merged into the clip", () => {
  const { json } = triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } });
  json.animations = [{ name: "kesher", samplers: [{ input: 0, output: 0 }], channels: [{ sampler: 0, target: { node: 1, path: "scale" } }] }];
  const back = readGlb(addSkinToGlb(writeGlb(json, new Uint8Array(36)), bend(), { duration: 1, fps: 10 }))!;
  assert.equal(back.json.animations.length, 1);
  const anim = back.json.animations[0];
  assert.equal(anim.channels.length, 3); // the part's own channel and the upper bone's two
  const [move, turn] = anim.channels.slice(1);
  assert.deepEqual([move.target, turn.target], [{ node: 2, path: "translation" }, { node: 2, path: "rotation" }]);
  const read = (acc: { bufferView: number; count: number; type: string }) => floats(back.bin, back.json.bufferViews[acc.bufferView].byteOffset, acc.count * ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[acc.type]);
  const times = back.json.accessors[anim.samplers[1].input];
  assert.deepEqual([times.count, times.min, times.max], [11, [0], [1]]);
  assert.deepEqual(read(back.json.accessors[anim.samplers[1].output]).slice(0, 3), [0, 0, 0]); // the head, not moved
  const q = read(back.json.accessors[anim.samplers[2].output]), last = q.slice(-4), want = eulerToQuat([0, 0, 90]);
  last.forEach((v: number, i: number) => assert.ok(Math.abs(v - want[i]) < 1e-6));
  assert.equal(back.json.skins[0].joints.length, 2);
  // Bones with no keys add no animation at all.
  const plain = readGlb(addSkinToGlb(triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } }).glb, arm()))!;
  assert.equal(plain.json.animations, undefined);
});

// ---------- hierarchy: parent bones, poses composed down the chain, joints nested in the GLB ----------
const chain = () => cleanBones([
  { id: "hip", head: [0, 0, 0], tail: [0, 1, 0] },
  { id: "knee", head: [0, 1, 0], tail: [0, 2, 0], parent: "hip" },
  { id: "foot", head: [0, 2, 0], tail: [0, 3, 0], parent: "knee" },
]);

test("cleanBones keeps real parents and drops unknown, self and looping ones", () => {
  const b = cleanBones([{ id: "a", head: [0, 0, 0], tail: [0, 1, 0], parent: "b" }, { id: "b", head: [0, 1, 0], tail: [0, 2, 0], parent: "a" }, { id: "c", head: [0, 0, 0], tail: [0, 1, 0], parent: "c" }, { id: "d", head: [0, 0, 0], tail: [0, 1, 0], parent: "zzz" }, { id: "e", head: [0, 0, 0], tail: [0, 1, 0], parent: "d" }]);
  assert.deepEqual(b.map((x: { parent?: string }) => x.parent), [undefined, "a", undefined, undefined, "d"]); // the loop is cut once, the rest stays
  assert.equal(chain()[2].parent, "knee");
});

test("boneBranch, setBoneParent and removeBoneKeepChildren keep the tree valid", () => {
  const c = chain();
  assert.deepEqual(boneBranch(c, 1), [1, 2]);
  assert.equal(setBoneParent(c, 0, "foot"), null); // would loop
  assert.equal(setBoneParent(c, 0, "nobody"), null);
  assert.equal(setBoneParent(c, 2, "hip")![2].parent, "hip");
  assert.equal("parent" in setBoneParent(c, 2, "")![2], false);
  const cut = removeBoneKeepChildren(c, 1);
  assert.deepEqual(cut.map((b: { id: string; parent?: string }) => [b.id, b.parent]), [["hip", undefined], ["foot", "hip"]]);
});

test("a parent's pose carries its children: turning the hip moves the foot, turning the knee leaves the hip", () => {
  const q = eulerToQuat([0, 0, 90]); // a quarter turn about z
  const whole = worldPoses(chain(), [{ q }, undefined, undefined]);
  // The foot's joint (0, 2, 0) turns about the hip's head (the origin): it ends up at (-2, 0, 0).
  const foot = poseVertex([0, 2, 0], [2, 0, 0, 0], [1, 0, 0, 0], chain(), [{ q }, undefined, undefined]);
  assert.ok(Math.abs(foot[0] + 2) < 1e-6 && Math.abs(foot[1]) < 1e-6);
  assert.deepEqual(whole[0].q, whole[2].q);
  const knee = poseVertex([0, 0.5, 0], [0, 0, 0, 0], [1, 0, 0, 0], chain(), [undefined, { q }, undefined]);
  assert.deepEqual(knee.map((v: number) => Math.round(v * 1e6) / 1e6), [0, 0.5, 0]); // the hip is not moved by the knee
  // Turn the knee about its own head: the foot (below it) swings round (0, 1, 0).
  const swung = poseVertex([0, 2, 0], [2, 0, 0, 0], [1, 0, 0, 0], chain(), [undefined, { q }, undefined]);
  assert.ok(Math.abs(swung[0] + 1) < 1e-6 && Math.abs(swung[1] - 1) < 1e-6);
  // Both turn: the hip's turn then carries the knee's result along.
  const both = poseVertex([0, 2, 0], [2, 0, 0, 0], [1, 0, 0, 0], chain(), [{ q }, { q }, undefined]);
  assert.ok(Math.abs(both[0] + 1) < 1e-6 && Math.abs(both[1] + 1) < 1e-6);
  // A move of the parent moves the child too.
  const moved = poseVertex([0, 2, 0], [2, 0, 0, 0], [1, 0, 0, 0], chain(), [{ t: [5, 0, 0] }, undefined, undefined]);
  assert.deepEqual(moved, [5, 2, 0]);
});

test("bone scale: a bone scaled 2 moves its vertices twice as far from its head, a child inherits it, no `s` changes nothing", () => {
  const near = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} vs ${b}`));
  // The knee's head is (0, 1, 0): a vertex 0.5 above it ends 1.0 above it.
  near(poseVertex([0, 1.5, 0], [1, 0, 0, 0], [1, 0, 0, 0], chain(), [undefined, { s: 2 }, undefined]), [0, 2, 0]);
  near(poseVertex([0.5, 1, 0], [1, 0, 0, 0], [1, 0, 0, 0], chain(), [undefined, { s: [2, 1, 1] }, undefined]), [1, 1, 0]);
  // The head itself stays put; a scale of 1 (number or list) is rest.
  near(poseVertex([0, 1, 0], [1, 0, 0, 0], [1, 0, 0, 0], chain(), [undefined, { s: 2 }, undefined]), [0, 1, 0]);
  // The hip scaled 2 about the origin carries the foot joint (0, 2, 0) to (0, 4, 0); the foot's own vertex likewise.
  const whole = worldPoses(chain(), [{ s: 2 }, undefined, undefined]);
  assert.deepEqual(whole[2].s, [2, 2, 2]);
  near(poseVertex([0, 2.5, 0], [2, 0, 0, 0], [1, 0, 0, 0], chain(), [{ s: 2 }, undefined, undefined]), [0, 5, 0]);
  // Child and parent scales multiply: hip 2, knee 3 -> a foot vertex 0.5 above the knee head goes 3 above the moved knee head.
  near(poseVertex([0, 1.5, 0], [2, 0, 0, 0], [1, 0, 0, 0], chain(), [{ s: 2 }, { s: 3 }, undefined]), [0, 2 + 0.5 * 6, 0]);
  // Scale then turn, about the head.
  const q = eulerToQuat([0, 0, 90]);
  near(poseVertex([0, 1.5, 0], [1, 0, 0, 0], [1, 0, 0, 0], chain(), [undefined, { s: 2, q }, undefined]), [-1, 1, 0]);
  // Without `s` (or with 1) the results are exactly today's, and no `s` appears in the world poses.
  const plain = worldPoses(chain(), [{ q }, { t: [1, 0, 0] }, undefined]);
  assert.deepEqual(worldPoses(chain(), [{ q, s: 1 }, { t: [1, 0, 0], s: [1, 1, 1] }, undefined]), plain);
  assert.ok(plain.every((w: object) => !("s" in w)));
});

test("bonePoses reads `s` from keys only when a key scales; the GLB gets a scale channel only then", () => {
  const key = (t: number, s: number[]) => ({ t, p: [0, 0, 0], r: [0, 0, 0], s });
  const bones = chain().map((b: { id: string }) => (b.id === "knee" ? { ...b, anim: [key(0, [1, 1, 1]), key(1, [3, 3, 3])] } : b.id === "foot" ? { ...b, anim: [key(0, [1, 1, 1]), key(1, [1, 1, 1])] } : b));
  const poses = bonePoses(bones, 0.5);
  assert.deepEqual(poses[1].s, [2, 2, 2]);
  assert.equal("s" in poses[2], false);
  assert.equal("s" in bonePoses(bones, 0)[1], false);
  const back = readGlb(addSkinToGlb(triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } }).glb, bones, { duration: 1, fps: 10 }))!;
  const paths = back.json.animations[0].channels.map((c: { target: { node: number; path: string } }) => `${c.target.node}:${c.target.path}`);
  assert.deepEqual(paths.filter((p: string) => p.endsWith("scale")), [`${back.json.skins[0].joints[1]}:scale`]);
  assert.equal(paths.length, 5); // knee: translation, rotation, scale; foot: translation, rotation
});

test("the GLB nests each joint under its parent joint, relative to its head, and the animation is relative too (read back)", () => {
  const bones = chain().map((b: { id: string }) => (b.id === "knee" ? { ...b, anim: [{ t: 0, p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, { t: 1, p: [0.5, 0, 0], r: [0, 0, 90], s: [1, 1, 1] }] } : b));
  const back = readGlb(addSkinToGlb(triangleGlb({ extras: { kesherSkin: { m: IDENTITY } } }).glb, bones, { duration: 1, fps: 2 }))!;
  const n = back.json.nodes, hip = 2, knee = 3, foot = 4;
  assert.deepEqual([n[hip].name, n[knee].name, n[foot].name], ["hip", "knee", "foot"]);
  assert.deepEqual(n[hip].children, [knee]);
  assert.deepEqual(n[knee].children, [foot]);
  assert.equal(n[foot].children, undefined);
  assert.deepEqual(n[0].children, [1, hip]); // only the parentless bone is under the root
  assert.deepEqual([n[hip].translation, n[knee].translation, n[foot].translation], [[0, 0, 0], [0, 1, 0], [0, 1, 0]]);
  assert.deepEqual(back.json.skins[0].joints, [hip, knee, foot]);
  const anim = back.json.animations[0], move = anim.channels.find((c: { target: { node: number; path: string } }) => c.target.node === knee && c.target.path === "translation");
  const acc = back.json.accessors[anim.samplers[move.sampler].output], v = floats(back.bin, back.json.bufferViews[acc.bufferView].byteOffset, acc.count * 3);
  assert.deepEqual(v.slice(0, 3), [0, 1, 0]); // at the start: the knee's offset from the hip, not its place in the model
  assert.deepEqual(v.slice(-3), [0.5, 1, 0]);
});

test("mirrorName swaps sides, keeps the case and marks a name with no side", async () => {
  const { mirrorName } = await import("../../../plugins/model-editor/ui/skin.js");
  assert.equal(mirrorName("arm.L"), "arm.R");
  assert.equal(mirrorName("Leg_r"), "Leg_l");
  assert.equal(mirrorName("Left hand"), "Right hand");
  assert.equal(mirrorName("יד שמאל"), "יד ימין");
  assert.equal(mirrorName("spine"), "spine.mirror");
  assert.equal(mirrorName("lower"), "lower.mirror"); // "lower" holds an l and an r but not as a side word
});

test("mirrorBones copies the bones across the plane, links the copies, and skips the middle and twins", () => {
  const rig = cleanBones([
    { id: "spine", head: [0, 0, 0], tail: [0, 1, 0] },
    { id: "shoulder.L", parent: "spine", head: [0, 1, 0], tail: [1, 1, 0], radius: 0.2, falloff: 2 },
    { id: "arm.L", parent: "shoulder.L", head: [1, 1, 0], tail: [2, 1, 0] },
  ]);
  const r = mirrorBones(rig, 0, 0);
  assert.equal(r.added, 2); // the spine is on the plane
  const byId = Object.fromEntries(r.bones.map((b: { id: string }) => [b.id, b]));
  assert.deepEqual(byId["shoulder.R"].tail, [-1, 1, 0]);
  assert.equal(byId["shoulder.R"].parent, "spine"); // its parent is on the plane, so no twin: the same parent
  assert.equal(byId["arm.R"].parent, "shoulder.R"); // its parent's own copy
  assert.equal(byId["shoulder.R"].radius, 0.2);
  assert.equal(byId["shoulder.R"].falloff, 2);
  // Done again, nothing more is added (the twins exist); the original bones are unchanged.
  assert.equal(mirrorBones(r.bones, 0, 0).added, 0);
  assert.deepEqual(byId["arm.L"].head, [1, 1, 0]);
  // Another plane and centre: z = 5.
  const z = mirrorBones(cleanBones([{ id: "a", head: [0, 0, 6], tail: [0, 1, 7] }]), 2, 5);
  assert.deepEqual(z.bones[1].head, [0, 0, 4]);
  assert.equal(z.bones[1].id, "a.mirror");
  assert.equal(mirrorBones(z.bones, 2, 5).added, 0);
  assert.equal(mirrorBones("nope" as never).added, 0);
});

test("mirrorBones copies a bone's keys mirrored: the copy's pose is the reflection of the original's", () => {
  const rig = cleanBones([{ id: "arm.L", head: [1, 0, 0], tail: [2, 0, 0], anim: [{ t: 0, p: [0.5, 1, 2], r: [10, 20, 30] }] }]);
  const [a, b] = mirrorBones(rig, 0, 0).bones;
  assert.deepEqual(b.anim[0].p, [-0.5, 1, 2]);
  assert.deepEqual(b.anim[0].r, [10, -20, -30]);
  // A point and its twin, posed by the two bones, stay mirror images.
  const flip = (v: number[]) => [-v[0]!, v[1]!, v[2]!];
  const bones = [a, b];
  const poses = bonePoses(bones, 0);
  const whole = worldPoses(bones, poses);
  const one = poseVertex([1.5, 0.3, 0.2], [0, 0, 0, 0], [1, 0, 0, 0], bones, poses, whole);
  const two = poseVertex([-1.5, 0.3, 0.2], [1, 0, 0, 0], [1, 0, 0, 0], bones, poses, whole);
  flip(one).forEach((v, i) => assert.ok(Math.abs(v - two[i]) < 1e-6, `${v} ${two[i]}`));
});
