import { test } from "node:test";
import assert from "node:assert/strict";
import { autoKeyChannels, changedChannels } from "./auto-key.js";

const pose = (p, r = [0, 0, 0], s = [1, 1, 1]) => ({ p, r, s });
const track = () => [
  { t: 0, p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], e: "linear" },
  { t: 2, p: [4, 0, 0], r: [0, 90, 0], s: [1, 1, 1], e: "linear" },
];

test("changedChannels names only the channels that differ", () => {
  assert.deepEqual(changedChannels(pose([0, 0, 0]), pose([0, 2, 0], [0, 0, 5])), ["py", "rz"]);
});

test("a change at a new time adds a key with only the changed channel set", () => {
  const out = autoKeyChannels(track(), 1, pose([2, 3, 0], [0, 45, 0]), pose([2, 0, 0], [0, 45, 0]));
  assert.deepEqual(out.channels, ["py"]);
  assert.equal(out.keys.length, 3);
  const k = out.keys[1];
  assert.equal(k.t, 1);
  assert.deepEqual(k.p, [2, 3, 0]);
  assert.ok(Math.abs(k.r[1] - 45) < 1e-6 && Math.abs(k.r[0]) < 1e-6); // rotation stays what the clip gives at 1 s
});

test("a change at a time that has a key replaces only that channel and keeps the rest", () => {
  const keys = track();
  const out = autoKeyChannels(keys, 2, pose([4, 0, 0], [0, 90, 0], [2, 1, 1]), pose([4, 0, 0], [0, 90, 0]));
  assert.deepEqual(out.channels, ["sx"]);
  assert.equal(out.keys.length, 2);
  assert.deepEqual(out.keys[1].s, [2, 1, 1]);
  assert.deepEqual(out.keys[1].r, [0, 90, 0]);
  assert.equal(out.keys[1].e, "linear");
});

test("no key when the value equals the interpolated value, or auto-key is off", () => {
  const keys = track();
  const same = autoKeyChannels(keys, 1, pose([2, 0, 0], [0, 45, 0]), pose([1, 0, 0], [0, 45, 0]));
  assert.equal(same.keys, keys);
  assert.deepEqual(same.channels, []);
  const off = autoKeyChannels(keys, 1, pose([9, 0, 0]), pose([2, 0, 0]), false);
  assert.equal(off.keys, keys);
});
