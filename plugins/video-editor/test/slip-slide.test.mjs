import { test } from "node:test";
import assert from "node:assert/strict";
import "../ui/timeline.js";

const { slipClip, slideClip } = globalThis.KTimeline;
const slice = (k) => k;
const played = (c) => (c.to - c.from) / (c.speed ?? 1);
const total = (clips) => clips.reduce((t, c) => t + played(c), 0);
// A hand-made timeline: three clips of 10 s from files of 60 s; the middle one plays at double speed (4 s as played).
const make = () => [{ from: 5, to: 15 }, { from: 20, to: 28, speed: 2 }, { from: 30, to: 40 }];

test("slipClip: in and out move together, the length stays", () => {
  const clips = make();
  const r = slipClip(clips, 1, 1, 60);
  assert.equal(r.moved, 1);
  assert.deepEqual([r.clips[1].from, r.clips[1].to], [22, 30], "1 s as played at speed 2 is 2 s of the file");
  assert.equal(played(r.clips[1]), 4);
  assert.equal(total(r.clips), total(clips));
  assert.deepEqual(r.clips[0], clips[0]);
  assert.deepEqual(r.clips[2], clips[2]);
});

test("slipClip: stops at the start and the end of the file", () => {
  const clips = make();
  assert.deepEqual([slipClip(clips, 0, -99, 60).clips[0].from, slipClip(clips, 0, -99, 60).clips[0].to], [0, 10]);
  assert.equal(slipClip(clips, 2, 99, 45).clips[2].to, 45);
  assert.equal(slipClip(clips, 2, 99, 40).moved, 0);
  assert.equal(slipClip(clips, 9, 1, 60).moved, 0);
  assert.equal(slipClip(clips, 0, NaN, 60).moved, 0);
});

test("slideClip: the clip moves, its neighbours' edges trim, the total length stays", () => {
  const clips = make();
  const r = slideClip(clips, 1, 2, [60, 60], slice);
  assert.equal(r.moved, 2);
  assert.equal(r.clips[0].to, 17, "the clip before ends 2 s later");
  assert.equal(r.clips[2].from, 32, "the clip after starts 2 s later");
  assert.deepEqual(r.clips[1], clips[1], "the slid clip keeps its in, out and length");
  assert.equal(total(r.clips), total(clips));
  const back = slideClip(clips, 1, -3, [60, 60], slice);
  assert.equal(back.clips[0].to, 12);
  assert.equal(back.clips[2].from, 27);
  assert.equal(total(back.clips), total(clips));
});

test("slideClip: limited by the neighbours and the files, needs a clip on each side", () => {
  const clips = make();
  assert.equal(slideClip(clips, 1, 99, [60, 60], slice).clips[2].from, 39.9, "the clip after keeps 0.1 s");
  assert.equal(slideClip(clips, 1, 99, [16, 60], slice).moved, 1, "the file before ends 1 s after the cut");
  assert.equal(slideClip(clips, 1, -99, [60, 60], slice).clips[0].to, 5.1, "the clip before keeps 0.1 s");
  assert.equal(slideClip(clips, 0, 1, [60, 60], slice).moved, 0);
  assert.equal(slideClip(clips, 2, 1, [60, 60], slice).moved, 0);
});
