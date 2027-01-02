import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { autoKeyChannels, changedChannels, shouldAutoKey, CHANNELS,channelValue, curveGraph, easePath, LIMITS, advance, autoKey, samePose, animationChatMessages, clipDuration, easeAt, eulerToQuat, quatToEuler, slerp, moveKey, neighbourKey, parseAnimationReply, removeKey, restoreKeys, sampleKeys, setEase, setKey } from "../../../plugins/model-editor/ui/animation.js";

const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const nearAll = (a: number[], b: number[], tol = 1e-9) => a.forEach((v, i) => near(v, b[i], tol));
type Key = { t: number; p: number[]; r: number[]; s: number[]; e: string };
const pose = (x: number, rot = 0, sc = 1) => ({ p: [x, 0, 0], r: [0, rot, 0], s: [sc, sc, sc] });

test("setKey keeps keys sorted, replaces one at the same time and keeps its easing", () => {
  let k: Key[] = setKey([], 2, pose(10), "linear");
  k = setKey(k, 0, pose(0));
  k = setKey(k, 2, pose(20));
  assert.deepEqual(k.map((x) => x.t), [0, 2]);
  assert.equal(k[1].p[0], 20);
  assert.equal(k[1].e, "linear");
  assert.equal(k[0].e, "ease");
});

test("remove, move and ease return new lists; moving onto a key replaces it", () => {
  const k: Key[] = setKey(setKey(setKey([], 0, pose(0)), 1, pose(5)), 2, pose(9));
  assert.equal(removeKey(k, 7), k);
  assert.deepEqual(removeKey(k, 1).map((x) => x.t), [0, 2]);
  const m: Key[] = moveKey(k, 1, 2);
  assert.deepEqual(m.map((x) => [x.t, x.p[0]]), [[0, 0], [2, 5]]);
  assert.equal(moveKey(k, 5, 6), k);
  assert.equal(setEase(k, 1, "hold")[1].e, "hold");
  assert.equal(setEase(k, 1, "bogus"), k);
});

test("sampleKeys holds outside the keys and interpolates with the earlier key's easing", () => {
  assert.equal(sampleKeys([], 1), null);
  const k: Key[] = setKey(setKey([], 0, pose(0, 0, 1), "linear"), 2, pose(10, 90, 3));
  assert.deepEqual(sampleKeys(k, -1)?.p, [0, 0, 0]);
  assert.deepEqual(sampleKeys(k, 9)?.p, [10, 0, 0]);
  const mid = sampleKeys(k, 1);
  assert.deepEqual([mid.p[0], mid.s[0]], [5, 2]);
  near(mid.r[1], 45);
  const held: Key[] = setEase(k, 0, "hold");
  assert.equal(sampleKeys(held, 1.9)?.p[0], 0);
  const eased: Key[] = setEase(k, 0, "ease");
  assert.equal(sampleKeys(eased, 0.5)?.p[0], 10 * easeAt("ease", 0.25));
});

test("easings run from 0 to 1 and stay inside", () => {
  for (const e of ["linear", "ease", "in", "out", "hold"]) {
    assert.equal(easeAt(e, 0), 0);
    assert.equal(easeAt(e, 1), 1);
    assert.equal(easeAt(e, -3), 0);
    assert.equal(easeAt(e, 4), 1);
  }
});

test("restoreKeys drops bad data, sorts, dedupes by time, clamps and caps; never throws", () => {
  assert.deepEqual(restoreKeys("not json"), []);
  assert.deepEqual(restoreKeys(null), []);
  const k: Key[] = restoreKeys([{ t: 2, p: [1e12, "x"], e: "bogus", evil: 1 }, null, { t: "no" }, { t: 1 }, { t: 2, p: [3, 0, 0] }]);
  assert.deepEqual(k.map((x) => x.t), [1, 2]);
  assert.deepEqual(k[1].p, [3, 0, 0]);
  assert.equal(k[1].e, "ease");
  assert.deepEqual(Object.keys(k[1]).sort(), ["e", "p", "r", "s", "t"]);
  assert.equal(restoreKeys([{ t: 1, p: [1e12, 0, 0] }])[0].p[0], LIMITS.pos[1]);
  const many = Array.from({ length: 500 }, (_, i) => ({ t: i / 10 }));
  assert.equal(restoreKeys(many).length, LIMITS.keys);
  assert.deepEqual(restoreKeys(JSON.stringify(k)), k);
});

test("duration, neighbour keys and play advance", () => {
  const a: Key[] = setKey([], 1, pose(0)), b: Key[] = setKey(setKey([], 0.5, pose(0)), 4, pose(1));
  assert.equal(clipDuration(2, [a, b]), 4);
  assert.equal(clipDuration(10, [a, b]), 10);
  assert.equal(clipDuration(NaN, []), 2);
  assert.equal(neighbourKey([a, b], 1, 1), 4);
  assert.equal(neighbourKey([a, b], 1, -1), 0.5);
  assert.equal(neighbourKey([a, b], 4, 1), 4);
  assert.deepEqual(advance(1, 0.5, 2, false), { t: 1.5, done: false });
  assert.deepEqual(advance(1.8, 0.5, 2, false), { t: 2, done: true });
  assert.equal(advance(1.8, 0.5, 2, true).t.toFixed(2), "0.30");
});

test("the chat reply is read from JSON text and cleaned", () => {
  assert.equal(parseAnimationReply("no json"), undefined);
  assert.equal(parseAnimationReply('{"keys":"x"}'), undefined);
  const k: Key[] = parseAnimationReply('Sure: {"keys":[{"t":1,"r":[0,360,0]},{"t":0}]}');
  assert.deepEqual(k.map((x) => x.t), [0, 1]);
  assert.equal(k[1].r[1], 360);
  assert.match(animationChatMessages([], "spin", 2)[1].content, /Request: spin/);
});

test("euler and quaternion convert both ways (XYZ order) within float tolerance", () => {
  nearAll(eulerToQuat([0, 90, 0]), [0, Math.SQRT1_2, 0, Math.SQRT1_2]);
  for (const r of [[10, 20, 30], [-80, 45, 170], [0, 0, 0], [33, -60, -120]]) {
    const back = quatToEuler(eulerToQuat(r));
    nearAll(eulerToQuat(back), eulerToQuat(r), 1e-9); // the same turn, even if the numbers differ
    nearAll(back, r, 1e-6);
  }
  near(quatToEuler(eulerToQuat([0, 90, 0]))[1], 90, 1e-5); // gimbal lock: no NaN
  assert.ok(quatToEuler(eulerToQuat([20, 90, 40])).every(Number.isFinite));
});

test("rotation is a slerp: even speed, unit length, shortest way, not an Euler mix", () => {
  const k: Key[] = setKey(setKey([], 0, { p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, "linear"), 1, { p: [0, 0, 0], r: [90, 90, 0], s: [1, 1, 1] });
  const half = sampleKeys(k, 0.5)!;
  // Half way between the identity and the full turn is half of the turn's angle about the same axis.
  const full = eulerToQuat([90, 90, 0]);
  const angle = 2 * Math.acos(Math.min(1, full[3]));
  const axis = full.slice(0, 3).map((v: number) => v / Math.sin(angle / 2));
  const s = Math.sin(angle / 4);
  nearAll(half.q, [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 4)]);
  near(Math.hypot(...(half.q as number[])), 1);
  // An Euler lerp would give [45, 45, 0]; the real half turn differs.
  assert.ok(Math.abs(half.r[0] - 45) > 1);
  // Even speed: the angle from the start grows in equal steps.
  const ang = (t: number) => 2 * Math.acos(Math.min(1, Math.abs(sampleKeys(k, t)!.q[3])));
  near(ang(0.25) * 2, ang(0.5), 1e-9); near(ang(0.75) - ang(0.5), ang(0.5) - ang(0.25), 1e-9);
  nearAll(sampleKeys(k, 1)!.q, full); nearAll(sampleKeys(k, 0)!.q, [0, 0, 0, 1]);
  // Shortest way: 0 to 350 degrees about y goes back 10 degrees, passing -5, not 175.
  const wrap: Key[] = setKey(setKey([], 0, pose(0, 0), "linear"), 1, pose(0, 350));
  near(sampleKeys(wrap, 0.5)!.r[1], -5, 1e-6);
  // Opposite quaternions are the same turn: slerp must not take the long way.
  nearAll(slerp([0, 0, 0, 1], [0, 0, 0, -1], 0.5), [0, 0, 0, 1]);
});

test("the sampled rotation agrees with the Euler it was made from at every key", () => {
  const k: Key[] = setKey(setKey([], 0, pose(0, 10), "ease"), 2, pose(4, 120));
  nearAll(sampleKeys(k, 0)!.r, [0, 10, 0], 1e-6);
  // y 120 is the same turn as (180, 60, 180) in XYZ order, so only the rotation itself is compared
  nearAll(sampleKeys(k, 2)!.q, eulerToQuat([0, 120, 0]));
});

test("autoKey: a change at a time becomes a key there; no change adds nothing", () => {
  const keys: Key[] = setKey(setKey([], 0, pose(0), "linear"), 2, pose(10), "linear");
  assert.equal(autoKey(keys, 1, pose(5)), keys, "the pose the clip already gives is not a change");
  assert.equal(autoKey(keys, 1, pose(7), pose(7)), keys, "same as before the gesture");
  const next: Key[] = autoKey(keys, 1, pose(20));
  assert.deepEqual(next.map((k) => k.t), [0, 1, 2]);
  assert.deepEqual(next[1].p, [20, 0, 0]);
  assert.equal(next[1].e, "ease", "a new key takes the default easing");
  const again: Key[] = autoKey(next, 1, pose(30));
  assert.equal(again.length, 3);
  assert.equal(again[1].p[0], 30);
  const kept: Key[] = autoKey(setKey(keys, 1, pose(5), "hold"), 1, pose(6));
  assert.equal(kept[1].e, "hold", "an old key keeps its easing");
});

test("autoKey: the first change of a part with no keys also keys where it stood, at 0", () => {
  const k: Key[] = autoKey([], 1.5, pose(4), pose(0));
  assert.deepEqual(k.map((x) => x.t), [0, 1.5]);
  assert.deepEqual([k[0].p[0], k[1].p[0]], [0, 4]);
  assert.equal(autoKey([], 1.5, pose(0), pose(0)).length, 0);
  assert.deepEqual(autoKey([], 0, pose(4), pose(0)).map((x: Key) => x.t), [0], "on frame 0 one key is enough");
});

test("autoKeyChannels: new time adds a key, same time replaces and keeps ease, changed mode keys the moved channel", () => {
  const keys: Key[] = setKey(setKey([], 0, pose(0), "linear"), 2, pose(10), "linear");
  const added: Key[] = autoKeyChannels(keys, 1, pose(5), pose(20), "all");
  assert.deepEqual(added.map((k) => k.t), [0, 1, 2]);
  const held: Key[] = autoKeyChannels(setKey(keys, 1, pose(5), "hold"), 1, pose(5), pose(9), "all");
  assert.equal(held.length, 3);
  assert.equal(held[1].e, "hold");
  assert.equal(held[1].p[0], 9);
  const moved = { ...pose(5), p: [5, 3, 0] };
  const some: Key[] = autoKeyChannels(keys, 1, pose(5), moved, "changed");
  assert.deepEqual(some[1].p, [5, 3, 0]);
  assert.equal(autoKeyChannels(keys, 1, pose(5), pose(5), "all"), keys);
  assert.equal(autoKeyChannels(keys, 1, pose(5), pose(5.00001), "changed"), keys);
  assert.deepEqual(changedChannels(pose(5), moved), ["py"]);
});

test("shouldAutoKey: only when on and not playing or scrubbing", () => {
  assert.equal(shouldAutoKey({ on: true }), true);
  assert.equal(shouldAutoKey({ on: true, playing: true }), false);
  assert.equal(shouldAutoKey({ on: true, scrubbing: true }), false);
  assert.equal(shouldAutoKey({ on: false }), false);
  assert.equal(shouldAutoKey(undefined), false);
});

test("samePose: rotation compares as a turn, so 0 and 360 degrees match", () => {
  assert.equal(samePose(pose(1, 0), pose(1, 360)), true);
  assert.equal(samePose(pose(1, 0), pose(1, 10)), false);
  assert.equal(samePose(pose(1), pose(1.001)), false);
  assert.equal(samePose(null, pose(1)), false);
});

test("easePath draws each easing in its box: a line, an S, a curve each way, and a step", () => {
  assert.equal(easePath("linear", 28, 18, 2), "M3.0 15.0 L14.0 9.0 L25.0 3.0");
  const step = easePath("hold", 28, 18, 4);
  assert.match(step, /^M3\.0 15\.0 L8\.5 15\.0 L14\.0 15\.0 L19\.5 15\.0 L25\.0 15\.0 L25\.0 3\.0$/);
  for (const e of ["ease", "in", "out"]) assert.notEqual(easePath(e, 28, 18), easePath("linear", 28, 18));
  // in-out starts and ends flat, ease-in is below the line and ease-out above it half way
  assert.ok(easeAt("in", 0.5) < 0.5 && easeAt("out", 0.5) > 0.5 && easeAt("ease", 0.5) === 0.5);
});

test("channelValue reads one number of a pose", () => {
  const pose = { p: [1, 2, 3], r: [10, 20, 30], s: [4, 5, 6] };
  assert.deepEqual(CHANNELS.map((c: string) => channelValue(pose, c)), [1, 2, 3, 10, 20, 30, 4, 5, 6]);
  assert.equal(channelValue(pose, "qq"), 0);
  assert.equal(channelValue(null, "px"), 0);
});

test("curveGraph: a path through the clip, a dot per key, a hold as a straight step, nothing without keys", () => {
  assert.equal(curveGraph([], "px", 2, 300, 90), null);
  const keys = [setKey([], 0, { p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, "linear"), ][0]!;
  const two = setKey(setKey([], 0, { p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, "hold"), 1, { p: [10, 0, 0], r: [0, 0, 0], s: [1, 1, 1] }, "linear");
  const g = curveGraph(two, "px", 2, 300, 90)!;
  assert.equal(g.dots.length, 2);
  assert.equal(g.lo, 0);
  assert.equal(g.hi, 10);
  assert.deepEqual(g.dots.map((d: { x: number }) => d.x), [0, 150]);
  // the first key holds: just before 1 s the curve is still at the bottom (y = 84), then it is at the top (y = 6) at 1 s
  assert.match(g.path, /L149\.9 84\.0 L150\.0 6\.0/);
  assert.equal(keys.length, 1);
  // a flat channel is centred, not divided by zero
  const flat = curveGraph(two, "py", 2, 300, 90)!;
  assert.ok(flat.dots.every((d: { y: number }) => d.y === 45));
});
