import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { bonePoses, cleanBones, poseNormal, poseSkin, poseSkinNormals, poseVertex, worldPoses } from "../../../plugins/model-editor/ui/skin.js";
// @ts-expect-error: same
import { eulerToQuat } from "../../../plugins/model-editor/ui/animation.js";
// @ts-expect-error: same
import { poseNormal as rigPoseNormal, setParent, worldPose } from "../../../plugins/model-editor/ui/rig.js";

const near = (a: number[], b: number[], tol = 1e-9) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${a} is not near ${b}`));
const finite = (a: number[]) => a.forEach((v) => assert.ok(Number.isFinite(v), `${a} is not finite`));

/** A parent bone at the origin and a child bone under it, both along +Y. */
const chain = () => cleanBones([
  { id: "hip", head: [0, 0, 0], tail: [0, 1, 0], radius: 0.2, falloff: 1 },
  { id: "knee", parent: "hip", head: [0, 1, 0], tail: [0, 2, 0], radius: 0.2, falloff: 1 },
]);

test("even scale: a bone's vertices scale about its head, and a child follows its parent's scale", () => {
  const bones = chain();
  // The hip scaled by 2 about its head (the origin): the knee's joint (0, 1, 0) goes to (0, 2, 0).
  near(poseVertex([0, 1, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 2, 2] }, undefined]), [0, 2, 0]);
  // The knee's own scale about its head (0, 1, 0): the foot (0, 2, 0) goes to (0, 3, 0).
  near(poseVertex([0, 2, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones, [undefined, { s: [2, 2, 2] }]), [0, 3, 0]);
  // Both: the knee's own scale about its head (0, 1, 0) takes the foot to (0, 3, 0), then the hip's scale
  // carries that to (0, 6, 0).
  near(poseVertex([0, 2, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 2, 2] }, { s: [2, 2, 2] }]), [0, 6, 0]);
  // A move still adds on top of the scale.
  near(poseVertex([0, 1, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 2, 2], t: [1, 0, 0] }, undefined]), [1, 2, 0]);
});

test("uneven scale: each axis scales on its own, and a parent's uneven scale reaches the child", () => {
  const bones = chain();
  near(poseVertex([1, 1, 1], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 3, 4] }]), [2, 3, 4]);
  // The hip's uneven scale carries the knee's joint (0, 1, 0) to (0, 3, 0); the knee's own uneven scale then
  // stretches the foot (0, 2, 0) about its head (0, 1, 0) to (0, 3, 0), and the hip's scale carries that to (0, 9, 0).
  near(poseVertex([0, 2, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 3, 4] }, { s: [1, 2, 1] }]), [0, 9, 0]);
  // The world pose of the child carries the product of the scales.
  const whole = worldPoses(bones, [{ s: [2, 3, 4] }, { s: [1, 2, 1] }]);
  near(whole[1].s, [2, 6, 4]);
  near(whole[1].t, [0, -3, 0]); // the knee's head offset (h - S_k(h) = [0, -1, 0]), carried by the hip's scale
});

test("normals of a scaled and rotated box: inverse transpose, then normalised", () => {
  const bones = chain();
  const q = eulerToQuat([0, 0, 90]); // +Y turns to -X
  // A normal along +Y under a scale of 2 on x and 1 on y: the inverse transpose gives (0, 1, 0) again,
  // not the (0, 2, 0) a plain scale would give.
  near(poseNormal([0, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 1, 1] }]), [0, 1, 0]);
  // A normal along +X under the same scale: (1, 0, 0) / 2, normalised back to (1, 0, 0).
  near(poseNormal([1, 0, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 1, 1] }]), [1, 0, 0]);
  // A diagonal normal under uneven scale: (1, 1, 0) -> (1/2, 1, 0) -> normalised.
  const d = Math.hypot(0.5, 1);
  near(poseNormal([1, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [2, 1, 1] }]), [0.5 / d, 1 / d, 0]);
  // Turned 90 degrees about Z, a +Y normal goes to -X (the turn is applied after the inverse scale).
  near(poseNormal([0, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ q, s: [2, 1, 1] }]), [-1, 0, 0]);
  // A whole mesh's normals: the same, per vertex.
  const out = poseSkinNormals([0, 1, 0, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0], bones, [{ s: [2, 1, 1] }]);
  near(Array.from(out), [0, 1, 0, 1, 0, 0]);
});

test("zero scale never gives NaN: the vertex collapses to the head, the normal drops the axis", () => {
  const bones = chain();
  const v = poseVertex([1, 2, 3], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [0, 0, 0] }]);
  finite(v);
  near(v, [0, 0, 0]); // the hip's head
  const n = poseNormal([1, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [0, 1, 1] }]);
  finite(n);
  near(n, [0, 1, 0]); // the x axis is dropped, the y axis stays
  const all = poseNormal([1, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [0, 0, 0] }]);
  finite(all);
  assert.deepEqual(all, [0, 0, 0]); // nothing left: zero, not NaN
  // A zero scale on the parent carries the child to the parent's head too.
  const child = poseVertex([0, 2, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones, [{ s: [0, 0, 0] }, undefined]);
  finite(child);
  near(child, [0, 0, 0]);
});

test("an unscaled pose is unchanged: positions and normals match the old behaviour", () => {
  const bones = chain();
  const q = eulerToQuat([0, 0, 90]);
  // The foot (0, 2, 0) turned about the hip's head (the origin) goes to (-2, 0, 0).
  near(poseVertex([0, 2, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ q }]), [-2, 0, 0]);
  // A normal turned the same way: +Y to -X.
  near(poseNormal([0, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ q }]), [-1, 0, 0]);
  // A move only: the normal is untouched.
  near(poseNormal([0, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], bones, [{ t: [5, 0, 0] }]), [0, 1, 0]);
  // A whole mesh posed with no scale is the same as before.
  const rest = [0, 2, 0, 0, 1, 0];
  near(Array.from(poseSkin(rest, [0, 0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0], bones, [{ q }])), [-2, 0, 0, -1, 0, 0]);
  // bonePoses carries the keys' scale through.
  const animated = cleanBones([{ id: "hip", head: [0, 0, 0], tail: [0, 1, 0], anim: [{ t: 0, p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, { t: 1, p: [0, 0, 0], r: [0, 0, 0], s: [2, 2, 2] }] }]);
  const at = bonePoses(animated, 1)[0];
  assert.deepEqual(at?.s, [2, 2, 2]);
  near(poseVertex([0, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], animated, bonePoses(animated, 1)), [0, 2, 0]);
});

test("rig.js: a part's normal follows its world pose's scale and turn", () => {
  const l = setParent(new Map(), "arm", "body");
  const poses = new Map([["body", { p: [10, 0, 0], q: eulerToQuat([0, 90, 0]), s: [2, 2, 2] }]]);
  // The arm has no pose: its world pose is the body's. A +X normal under the body's turn (x -> -z) goes to -Z.
  near(rigPoseNormal(l, poses, "arm", [1, 0, 0]), [0, 0, -1]);
  // An uneven scale on the body: a diagonal normal is divided by the scale, then turned.
  const uneven = new Map([["body", { p: [0, 0, 0], q: [0, 0, 0, 1], s: [2, 1, 1] }]]);
  const d = Math.hypot(0.5, 1);
  near(rigPoseNormal(l, uneven, "arm", [1, 1, 0]), [0.5 / d, 1 / d, 0]);
  // A zero scale drops the axis instead of giving NaN.
  const zero = new Map([["body", { p: [0, 0, 0], q: [0, 0, 0, 1], s: [0, 1, 1] }]]);
  const n = rigPoseNormal(l, zero, "arm", [1, 1, 0]);
  finite(n);
  near(n, [0, 1, 0]);
  // The world pose itself still carries the scale (the existing rig behaviour).
  near(worldPose(l, poses, "arm").s, [2, 2, 2]);
});
