import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { ancestorsOf, canParent, childrenOf, cleanLinks, depthOf, descendantsOf, dropParent, dropZone, parentOptions, parentsFirst, reexpressKeys, removeNode, setParent, worldPose } from "../../../plugins/model-editor/ui/rig.js";
// @ts-expect-error: same
import { eulerToQuat, sampleKeys, setKey } from "../../../plugins/model-editor/ui/animation.js";

type Links = Map<string, string>;
const near = (a: number[], b: number[], tol = 1e-9) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${a} is not near ${b}`));
const chain = (): Links => setParent(setParent(new Map(), "hand", "arm"), "arm", "body");

test("a key pair at scale 1 and 2 samples 1.5 halfway, linearly and per axis", () => {
  const key = (t: number, s: number[]) => ({ t, p: [0, 0, 0], r: [0, 0, 0], s, e: "linear" });
  const keys = [key(0, [1, 1, 1]), key(1, [2, 1, 3])];
  near(sampleKeys(keys, 0.5).s, [1.5, 1, 2]);
  near(sampleKeys(keys, 2).s, [2, 1, 3]);
});

test("setParent links parts, refuses loops and itself, and returns the same links when nothing changes", () => {
  const l = chain();
  assert.equal(l.get("hand"), "arm");
  assert.equal(setParent(l, "body", "hand"), l); // body under its own grandchild would be a loop
  assert.equal(setParent(l, "arm", "arm"), l);
  assert.equal(setParent(l, "hand", "arm"), l);
  assert.ok(!canParent(l, "body", "arm"));
  assert.ok(canParent(l, "hand", "body") && canParent(l, "hand", null) && !canParent(l, "", "body"));
  assert.equal(setParent(l, "hand", null).has("hand"), false);
  assert.equal(l.has("hand"), true); // the old links are untouched
});

test("ancestors, children, descendants, depth and the parent menu list", () => {
  const l = chain();
  assert.deepEqual(ancestorsOf(l, "hand"), ["arm", "body"]);
  assert.deepEqual(childrenOf(l, "body"), ["arm"]);
  assert.deepEqual(descendantsOf(l, "body"), ["arm", "hand"]);
  assert.equal(depthOf(l, "hand"), 2);
  assert.deepEqual(parentOptions(l, ["body", "arm", "hand", "leg"], "arm"), ["body", "leg"]); // not itself, not its child
  assert.deepEqual(parentsFirst(l, ["hand", "leg", "arm", "body"]), ["leg", "body", "arm", "hand"]);
});

test("removeNode moves the children up and cleanLinks drops bad entries and loops", () => {
  const l = removeNode(chain(), "arm");
  assert.equal(l.get("hand"), "body");
  assert.equal(l.has("arm"), false);
  const c: Links = cleanLinks([["a", "b"], ["b", "c"], ["c", "a"], ["x", "x"], [1, "q"], "no", ["", "z"]]);
  assert.deepEqual([...c], [["a", "b"], ["b", "c"]]); // c -> a would close a loop
  assert.equal(cleanLinks("junk").size, 0);
  assert.equal(cleanLinks({ k: "p" }).get("k"), "p");
});

test("a child follows its parent: world pose through move, turn and scale", () => {
  const l = chain();
  const poses = new Map([
    ["body", { p: [10, 0, 0], q: eulerToQuat([0, 90, 0]), s: [2, 2, 2] }],
    ["arm", { p: [1, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }],
  ]);
  // arm is 1 along the body's x, scaled to 2, then turned 90 degrees about y (x -> -z): world (10, 0, -2)
  near(worldPose(l, poses, "arm").p, [10, 0, -2]);
  near(worldPose(l, poses, "arm").s, [2, 2, 2]);
  near(worldPose(l, poses, "arm").q, eulerToQuat([0, 90, 0]));
  assert.deepEqual(worldPose(l, poses, "hand").p, worldPose(l, poses, "arm").p); // hand has no pose: it stays on the arm
  assert.deepEqual(worldPose(l, new Map(), "hand").s, [1, 1, 1]);
});

test("keys animate through the hierarchy: the child moves with the parent's key and adds its own", () => {
  const l = chain();
  const pose = (x: number, y: number) => ({ p: [x, 0, 0], r: [0, y, 0], s: [1, 1, 1] });
  const body = setKey(setKey([], 0, pose(0, 0), "linear"), 2, pose(8, 90));
  const arm = setKey(setKey([], 0, pose(1, 0), "linear"), 2, pose(1, 0)); // the arm itself never moves
  const at = (t: number) => {
    const b = sampleKeys(body, t), a = sampleKeys(arm, t);
    return worldPose(l, new Map([["body", b], ["arm", a]]), "arm");
  };
  near(at(0).p, [1, 0, 0]);
  near(at(1).p, [4 + Math.cos(Math.PI / 4), 0, -Math.sin(Math.PI / 4)], 1e-9); // body at x 4 turned 45 degrees, arm 1 out
  near(at(2).p, [8, 0, -1], 1e-9);
});

test("keys put in a new parent's space give the same world pose at every key", () => {
  const r = Math.SQRT1_2;
  const oldP = { p: [1, 2, 3], q: [0, 0, r, r], s: [2, 2, 2] }; // turned 90 degrees about z, twice as big
  const newP = { p: [-4, 0.5, 2], q: eulerToQuat([30, 40, 50]), s: [0.5, 0.5, 0.5] };
  const keys = [{ t: 0, p: [1, 0, 0], r: [10, 20, 30], s: [1, 2, 1], e: "ease" }, { t: 1, p: [0, 3, -1], r: [0, 0, 90], s: [1, 1, 1], e: "linear" }];
  const out = reexpressKeys(keys, oldP, newP);
  assert.deepEqual(out.map((k) => [k.t, k.e]), [[0, "ease"], [1, "linear"]]);
  const world = (parent: typeof oldP, k: (typeof keys)[number]) => worldPose(setParent(new Map(), "c", "p"), new Map([["p", parent], ["c", { p: k.p, q: eulerToQuat(k.r), s: k.s }]]), "c");
  keys.forEach((k, i) => {
    const a = world(oldP, k), b = world(newP, out[i]!);
    a.p.forEach((v: number, j: number) => assert.ok(Math.abs(v - b.p[j]!) < 1e-3, `p${j}`));
    a.s.forEach((v: number, j: number) => assert.ok(Math.abs(v - b.s[j]!) < 1e-3, `s${j}`));
    // the same turn (a quaternion and its negative are one turn)
    const d = Math.abs(a.q.reduce((n: number, v: number, j: number) => n + v * b.q[j]!, 0));
    assert.ok(Math.abs(d - 1) < 1e-4, "q");
  });
  assert.deepEqual(keys[0]!.p, [1, 0, 0]); // the originals are untouched
});

test("moving a part to the top level and back gives its keys back", () => {
  const root = { p: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] }, par = { p: [3, 0, 0], q: eulerToQuat([0, 45, 0]), s: [1.5, 1.5, 1.5] };
  const keys = [{ t: 0, p: [1, 1, 0], r: [0, 0, 20], s: [1, 1, 1], e: "ease" }];
  const there = reexpressKeys(reexpressKeys(keys, par, root), root, par)[0]!;
  keys[0]!.p.forEach((v, j) => assert.ok(Math.abs(v - there.p[j]!) < 1e-3));
  keys[0]!.r.forEach((v, j) => assert.ok(Math.abs(v - there.r[j]!) < 1e-2));
});

test("dropParent: into a row = that row, beside a row = its parent, never a loop or a no-op", () => {
  const l = chain(); // hand < arm < body
  assert.equal(dropParent(l, "hand", "body", "into"), "body");
  assert.equal(dropParent(l, "hand", "body", "beside"), null, "beside a top-level row = top level");
  assert.equal(dropParent(l, "body", "hand", "into"), undefined, "a part into its own descendant");
  assert.equal(dropParent(l, "body", "arm", "beside"), undefined, "beside a descendant is under the part itself");
  assert.equal(dropParent(l, "arm", "arm", "into"), undefined, "onto itself");
  assert.equal(dropParent(l, "hand", "arm", "into"), undefined, "already there");
  assert.equal(dropParent(l, "hand", null, "into"), null, "the empty list = top level");
  assert.equal(dropParent(l, "body", null, "into"), undefined, "top level already");
  assert.equal(dropParent(l, "", "arm", "into"), undefined);
  assert.equal(dropParent(l, "hand", "body", "beside"), null);
  assert.equal(dropParent(l, "arm", "hand", "beside"), undefined, "beside its own child");
});

test("dropZone splits a row: edges beside, middle into", () => {
  assert.equal(dropZone(0.1), "beside");
  assert.equal(dropZone(0.5), "into");
  assert.equal(dropZone(0.9), "beside");
  assert.equal(dropZone(0.25), "beside");
});
