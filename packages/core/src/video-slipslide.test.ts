import { test } from "node:test";
import assert from "node:assert/strict";
import { slip, slide, MIN_CLIP, type Clip } from "./video-slipslide.js";

const clip = (id: string, start: number, duration: number, sourceIn: number, sourceLength: number): Clip => ({ id, start, duration, sourceIn, sourceLength });

test("slip moves sourceIn without moving the clip on the timeline", () => {
  const c = clip("a", 10, 4, 5, 20);
  const r = slip(c, 2);
  assert.deepEqual(r.clip, { id: "a", start: 10, duration: 4, sourceIn: 7, sourceLength: 20 });
  assert.equal(r.reason, undefined);
  assert.deepEqual(c, clip("a", 10, 4, 5, 20), "the input is not changed");
});

test("slip clamps at both ends of the source", () => {
  const c = clip("a", 0, 4, 5, 20);
  assert.deepEqual(slip(c, -99).clip.sourceIn, 0);
  assert.match(slip(c, -99).reason!, /start of the source/);
  assert.equal(slip(c, 99).clip.sourceIn, 16, "sourceLength - duration");
  assert.match(slip(c, 99).reason!, /end of the source/);
  assert.equal(slip(c, 11).clip.sourceIn, 16, "exactly at the end is not clamped");
  assert.equal(slip(c, 11).reason, undefined);
});

test("slide moves an interior clip and trims both neighbours, keeping the track ends", () => {
  const track = [clip("a", 0, 4, 0, 10), clip("b", 4, 4, 2, 20), clip("c", 8, 4, 3, 20)];
  const r = slide(track, "b", 1);
  assert.deepEqual(r.track, [
    { id: "a", start: 0, duration: 5, sourceIn: 0, sourceLength: 10 },
    { id: "b", start: 5, duration: 4, sourceIn: 2, sourceLength: 20 },
    { id: "c", start: 9, duration: 3, sourceIn: 4, sourceLength: 20 },
  ]);
  assert.equal(r.reason, undefined);
  assert.equal(r.track[0]!.start, 0);
  assert.equal(r.track[2]!.start + r.track[2]!.duration, 12, "the last end stays put");
  assert.deepEqual(track, [clip("a", 0, 4, 0, 10), clip("b", 4, 4, 2, 20), clip("c", 8, 4, 3, 20)], "the input is not changed");
});

test("slide left trims the previous clip and extends the next one", () => {
  const track = [clip("a", 0, 4, 0, 10), clip("b", 4, 4, 2, 20), clip("c", 8, 4, 3, 20)];
  const r = slide(track, "b", -1);
  assert.deepEqual(r.track, [
    { id: "a", start: 0, duration: 3, sourceIn: 0, sourceLength: 10 },
    { id: "b", start: 3, duration: 4, sourceIn: 2, sourceLength: 20 },
    { id: "c", start: 7, duration: 5, sourceIn: 2, sourceLength: 20 },
  ]);
  assert.equal(r.reason, undefined);
});

test("slide clamps when a neighbour would go under the minimum length", () => {
  // Both neighbours have plenty of source, so only the minimum length binds.
  const track = [clip("a", 0, 4, 0, 100), clip("b", 4, 4, 2, 100), clip("c", 8, 4, 10, 100)];
  const r = slide(track, "b", 10);
  assert.equal(r.track[1]!.start, 4 + (4 - MIN_CLIP), "only as far as the next clip keeps MIN_CLIP");
  assert.equal(r.track[2]!.duration, MIN_CLIP);
  assert.match(r.reason!, /minimum length/);
  const l = slide(track, "b", -10);
  assert.equal(l.track[0]!.duration, MIN_CLIP);
  assert.match(l.reason!, /minimum length/);
});

test("slide clamps when a neighbour's source runs out", () => {
  const track = [clip("a", 0, 4, 6, 10), clip("b", 4, 4, 2, 20), clip("c", 8, 4, 3, 20)];
  const r = slide(track, "b", 10);
  assert.equal(r.track[0]!.duration, 4, "the previous clip has only 0 left in its source");
  assert.equal(r.track[1]!.start, 4);
  assert.match(r.reason!, /previous clip runs out of source/);
  const l = slide(track, "b", -10);
  assert.equal(l.track[2]!.sourceIn, 0, "the next clip cannot go before its source start");
  assert.equal(l.track[1]!.start, 4 - 3);
  assert.match(l.reason!, /next clip runs out of source/);
});

test("slide on the first clip trims only the next clip", () => {
  const track = [clip("a", 0, 4, 0, 10), clip("b", 4, 4, 2, 20), clip("c", 8, 4, 3, 20)];
  const r = slide(track, "a", 1);
  assert.deepEqual(r.track, [
    { id: "a", start: 1, duration: 4, sourceIn: 0, sourceLength: 10 },
    { id: "b", start: 5, duration: 3, sourceIn: 3, sourceLength: 20 },
    { id: "c", start: 8, duration: 4, sourceIn: 3, sourceLength: 20 },
  ]);
  assert.equal(r.reason, undefined);
  const l = slide(track, "a", -1);
  assert.equal(l.track[0]!.start, 0, "the first clip cannot start before the track");
  assert.match(l.reason!, /before the track/);
});

test("slide on the last clip trims only the previous clip", () => {
  const track = [clip("a", 0, 4, 0, 10), clip("b", 4, 4, 2, 20), clip("c", 8, 4, 3, 20)];
  const r = slide(track, "c", -1);
  assert.deepEqual(r.track, [
    { id: "a", start: 0, duration: 4, sourceIn: 0, sourceLength: 10 },
    { id: "b", start: 4, duration: 3, sourceIn: 2, sourceLength: 20 },
    { id: "c", start: 7, duration: 4, sourceIn: 3, sourceLength: 20 },
  ]);
  assert.equal(r.reason, undefined);
});

test("slide with an unknown id or a zero move leaves the track as it is", () => {
  const track = [clip("a", 0, 4, 0, 10), clip("b", 4, 4, 2, 20)];
  assert.deepEqual(slide(track, "nope", 1).track, track);
  assert.match(slide(track, "nope", 1).reason!, /no clip/);
  assert.deepEqual(slide(track, "b", 0).track, track);
  assert.equal(slide(track, "b", 0).reason, undefined);
});
