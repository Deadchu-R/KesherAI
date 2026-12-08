import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { cleanBones, distToSegment, envelopeWeight, poseVertex, skinSummary, skinWeights } from "../../../plugins/model-editor/ui/skin.js";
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
