import { test } from "node:test";
import assert from "node:assert/strict";
import { addMarker, cleanMarkers, edgeTimes, editLength, keepAround, markerNear, renameMarker, rippleDelete, snap, stepMarker } from "./video-timeline.js";
import { sliceKeys } from "./video-ramp.js";
// @ts-expect-error plain browser scripts, they set globalThis.KKeyframes, KRamp and KTimeline
import "../../../plugins/video-editor/ui/keyframes.js";
// @ts-expect-error plain browser script
import "../../../plugins/video-editor/ui/ramp.js";
// @ts-expect-error plain browser script
import "../../../plugins/video-editor/ui/timeline.js";

type Clip = { id?: number; from: number; to: number; speed?: number; into?: unknown; opacity?: Array<{ t: number; v: number }> };
const P = globalThis as unknown as { KTimeline: Record<string, (...a: unknown[]) => unknown>; KRamp: { slice: (...a: unknown[]) => unknown } };
const ids = () => { let n = 100; return () => n++; };

test("markers: junk dropped, sorted, near twins merged, names cut", () => {
  assert.deepEqual(cleanMarkers([{ t: 5, label: "  b  " }, { t: -1 }, { t: "x" }, { t: 1, label: "a".repeat(80) }, { t: 5.05, label: "twin" }]).map((m) => [m.t, m.label.length]), [[1, 40], [5.05, 4]]);
  assert.deepEqual(cleanMarkers(null), []);
  assert.deepEqual(addMarker([{ t: 2, label: "x" }], 2.04, "y"), [{ t: 2.04, label: "y" }]);
  assert.equal(stepMarker([{ t: 1, label: "" }, { t: 4, label: "" }], 1, 1), 4);
  assert.equal(stepMarker([{ t: 1, label: "" }, { t: 4, label: "" }], 4, 1), undefined);
  assert.equal(stepMarker([{ t: 1, label: "" }, { t: 4, label: "" }], 4, -1), 1);
});

test("marker names: a marker is found within 0.1 s, renamed (trimmed, cut, cleared), and the page does the same", () => {
  const list = [{ t: 2, label: "" }, { t: 8, label: "Intro" }];
  assert.deepEqual(markerNear(list, 2.05), list[0]);
  assert.equal(markerNear(list, 2.2), undefined);
  assert.deepEqual(renameMarker(list, 2.04, "  The   start  "), [{ t: 2, label: "The start" }, list[1]]);
  assert.equal(renameMarker(list, 8, "x".repeat(90))[1]!.label.length, 40);
  assert.equal(renameMarker(list, 8, "")[1]!.label, "", "an empty name clears it");
  assert.deepEqual(renameMarker(list, 5, "nowhere"), list, "no marker there: as it was");
  assert.notEqual(renameMarker(list, 5, "nowhere"), list, "a new list, the old one untouched");
  for (const [t, name] of [[2.04, "  The   start  "], [8, ""], [5, "z"]] as const) assert.deepEqual(P.KTimeline.renameMarker!(list, t, name), renameMarker(list, t, name));
  assert.deepEqual(P.KTimeline.markerNear!(list, 7.95), markerNear(list, 7.95));
});

test("snap sticks to the nearest point within reach only", () => {
  assert.deepEqual(snap(3.04, [1, 3, 3.1], 0.05), { t: 3, to: 3 });
  assert.deepEqual(snap(3.04, [1, 3.5], 0.05), { t: 3.04 });
  assert.deepEqual(snap(2, [], 1), { t: 2 });
});

test("edges and the length follow each clip's speed", () => {
  const clips: Clip[] = [{ from: 0, to: 4 }, { from: 10, to: 14, speed: 2 }];
  assert.deepEqual(edgeTimes(clips), [0, 4, 6]);
  assert.equal(editLength(clips), 6);
});

test("ripple delete: inside, across a cut, a middle range and the speed", () => {
  const clips: Clip[] = [{ id: 1, from: 0, to: 10 }, { id: 2, from: 20, to: 30, speed: 2 }];
  // across the cut between the clips: 8-12 (the second clip plays 10 s of source in 5 s; 10..12 is 4 s of its source)
  const r = rippleDelete(clips, 8, 12, ids());
  assert.deepEqual(r.clips.map((c) => [c.from, c.to, c.speed]), [[0, 8, undefined], [24, 30, 2]]);
  assert.equal(r.removed, 4);
  // inside one clip: split in two, the second gets a new id and no way in
  const m = rippleDelete([{ id: 1, from: 0, to: 10, into: { kind: "fade", seconds: 0.5 } } as Clip], 3, 5, ids());
  assert.deepEqual(m.clips.map((c) => [c.id, c.from, c.to, c.into !== undefined]), [[1, 0, 3, true], [100, 5, 10, false]]);
  // a whole clip inside the range goes
  assert.equal(rippleDelete(clips, 0, 10, ids()).clips.length, 1);
  // nothing: outside, empty, or everything
  assert.equal(rippleDelete(clips, 50, 60).removed, 0);
  assert.equal(rippleDelete(clips, 3, 3).removed, 0);
  assert.equal(rippleDelete(clips, 0, 99).removed, 0);
  // order of a and b does not matter
  assert.deepEqual(rippleDelete(clips, 12, 8).clips, rippleDelete(clips, 8, 12).clips);
});

test("ripple delete keeps keyframes in step and drops slivers", () => {
  const c: Clip = { id: 1, from: 0, to: 10, opacity: [{ t: 0, v: 0 }, { t: 10, v: 1 }] };
  const r = rippleDelete([c], 2, 6);
  assert.deepEqual(r.clips[0]!.opacity, sliceKeys(c.opacity as never, 0, 2, 1));
  assert.deepEqual(r.clips[1]!.opacity, sliceKeys(c.opacity as never, 6, 10, 1));
  // a 0.05 s tail is dropped
  assert.equal(rippleDelete([{ from: 0, to: 10 }], 2, 9.95).clips.length, 1);
});

test("the page's copy gives the same answers", () => {
  const T = P.KTimeline;
  const slice = (k: unknown, a: unknown, b: unknown, s: unknown) => P.KRamp.slice(k, a, b, s);
  const clips: Clip[] = [{ id: 1, from: 0, to: 10, opacity: [{ t: 0, v: 0 }, { t: 10, v: 1 }] }, { id: 2, from: 20, to: 30, speed: 2, into: { kind: "fade", seconds: 0.4 } }];
  for (const [a, b] of [[8, 12], [1, 3], [0, 4], [11, 20], [3, 3.04]] as const) {
    assert.deepEqual(T.rippleDelete!(clips, a, b, ids(), slice), rippleDelete(clips, a, b, ids()), `${a}-${b}`);
  }
  const m = [{ t: 4, label: "x" }, { t: 4.02 }, { t: 1 }, { t: "z" }];
  assert.deepEqual(T.cleanMarkers!(m), cleanMarkers(m));
  assert.deepEqual(T.addMarker!([{ t: 2, label: "x" }], 2.04, "y"), addMarker([{ t: 2, label: "x" }], 2.04, "y"));
  assert.equal(T.stepMarker!(cleanMarkers(m), 1, 1), stepMarker(cleanMarkers(m), 1, 1));
  assert.deepEqual(T.snap!(3.04, [3, 5], 0.1), snap(3.04, [3, 5], 0.1));
  assert.deepEqual(T.edgeTimes!(clips), edgeTimes(clips));
});

test("keepAround: the gaps between the removed ranges", () => {
  assert.deepEqual(keepAround(20, [{ start: 5, end: 8 }, { start: 15, end: 12 }]), [{ from: 0, to: 5 }, { from: 8, to: 12 }, { from: 15, to: 20 }]);
  assert.deepEqual(keepAround(20, [{ start: 0, end: 20 }]), []);
  assert.deepEqual(keepAround(20, [{ start: 3, end: 10 }, { start: 8, end: 12 }]), [{ from: 0, to: 3 }, { from: 12, to: 20 }]);
  assert.deepEqual(keepAround(10, [{ start: 9.95, end: 12 }]), [{ from: 0, to: 9.95 }]);
});
