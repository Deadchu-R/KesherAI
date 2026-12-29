import { test } from "node:test";
import assert from "node:assert/strict";
import { addMarker, cleanMarkers, edgeTimes, editLength, keepAround, mapTime, markerNear, moveMarkers, moveSpans, renameMarker, rippleDelete, rollEdge, snap, stepMarker, trimChange, trimEdge, trimReadout } from "./video-timeline.js";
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

test("trimEdge: the start or end moves, the clips after follow, limits hold, the curves follow", () => {
  const clips: Clip[] = [
    { id: 1, from: 0, to: 10 },
    { id: 2, from: 20, to: 30, speed: 2, opacity: [{ t: 0, v: 1 }, { t: 5, v: 0 }] },
    { id: 3, from: 40, to: 50 },
  ];
  // The end of the first clip: 3 s shorter, the others come up by 3 s.
  const a = trimEdge(clips, 0, "end", -3, 60);
  assert.deepEqual(a.clips.map((c) => [c.from, c.to]), [[0, 7], [20, 30], [40, 50]]);
  assert.equal(a.moved, -3);
  assert.deepEqual(edgeTimes(a.clips), [0, 7, 12, 22]);
  assert.deepEqual(clips[0], { id: 1, from: 0, to: 10 }, "the input is untouched");
  // It cannot grow past the end of the file, nor shrink below 0.1 s of source.
  assert.deepEqual(trimEdge(clips, 0, "end", 99, 12).clips[0], { id: 1, from: 0, to: 12 });
  assert.equal(trimEdge(clips, 0, "end", 99, 12).moved, 2);
  assert.equal(trimEdge(clips, 0, "end", -99, 60).clips[0]!.to, 0.1);
  assert.equal(trimEdge(clips, 0, "start", 99, 60).clips[0]!.from, 9.9);
  assert.equal(trimEdge(clips, 0, "start", -5, 60).clips[0]!.from, 0, "not before the start of the file");
  assert.equal(trimEdge(clips, 0, "start", -5, 60).moved, 0);
  // The start of the fast clip: 1 s as played is 2 s of the source; the curve is cut to match (value at 1 s kept as a key).
  const b = trimEdge(clips, 1, "start", 1, 60);
  assert.deepEqual([b.clips[1]!.from, b.clips[1]!.to, b.moved], [22, 30, 1]);
  assert.deepEqual(b.clips[1]!.opacity, [{ t: 0, v: 0.8 }, { t: 4, v: 0 }]);
  // Growing the end holds the curve's last value.
  const c = trimEdge(clips, 1, "end", 2, 60);
  assert.deepEqual([c.clips[1]!.to, c.moved], [34, 2]);
  assert.deepEqual(c.clips[1]!.opacity!.at(-1), { t: 7, v: 0 });
  // Pictures have no end of file.
  assert.equal(trimEdge(clips, 2, "end", 100, Infinity).clips[2]!.to, 150);
  for (const bad of [NaN, Infinity]) assert.equal(trimEdge(clips, 0, "end", bad, 60).moved, 0);
  assert.equal(trimEdge(clips, 7, "end", 1, 60).moved, 0);
});

test("rollEdge: the cut moves, the length of the edit does not, both clips set the limit", () => {
  const clips: Clip[] = [{ from: 0, to: 10 }, { from: 20, to: 30, speed: 2 }, { from: 40, to: 50 }];
  const total = editLength(clips);
  const r = rollEdge(clips, 0, 2, [60, 60]);
  assert.deepEqual(r.clips.slice(0, 2).map((c) => [c.from, c.to]), [[0, 12], [24, 30]], "the second clip starts later by 2 played s = 4 s of source");
  assert.equal(r.moved, 2);
  assert.equal(editLength(r.clips), total);
  const back = rollEdge(clips, 1, -1, [60, 60]);
  assert.deepEqual(back.clips.slice(1).map((c) => [c.from, c.to]), [[20, 28], [39, 50]]);
  assert.equal(editLength(back.clips), total);
  // Limited by the first file's length and by the second clip's own length (0.1 s of source is left).
  assert.equal(rollEdge(clips, 0, 99, [11, 60]).moved, 1);
  assert.equal(rollEdge(clips, 0, 99, [60, 60]).clips[1]!.from, 29.9);
  assert.equal(rollEdge(clips, 0, -99, [60, 60]).clips[0]!.to, 0.1);
  assert.equal(rollEdge(clips, 0, -99, [60, 60]).clips[1]!.from, 0.2, "the first clip keeps 0.1 s, so the second (twice as fast) starts 19.8 s of source earlier");
  assert.equal(rollEdge(clips, 2, 1, [60, 60]).moved, 0, "no clip after the last");
});

test("the page's trim and roll give the same answers", () => {
  const clips: Clip[] = [{ id: 1, from: 0, to: 10, opacity: [{ t: 0, v: 1 }, { t: 10, v: 0.2 }] }, { id: 2, from: 20, to: 30, speed: 2 }];
  const slice = P.KRamp.slice;
  for (const [i, edge, dt, len] of [[0, "end", -3, 60], [1, "start", 2, 60], [1, "end", 40, 33], [0, "start", -1, 60]] as const) assert.deepEqual(P.KTimeline.trimEdge!(clips, i, edge, dt, len, slice), trimEdge(clips, i, edge, dt, len));
  for (const dt of [3, -4, 99, -99]) assert.deepEqual(P.KTimeline.rollEdge!(clips, 0, dt, [30, 60], slice), rollEdge(clips, 0, dt, [30, 60]));
});

test("mapTime / moveSpans: texts follow a ripple delete and a ripple trim; the page copy agrees", () => {
  const gap = { kind: "gap", lo: 10, hi: 14 } as const;
  assert.equal(mapTime(5, gap), 5);
  assert.equal(mapTime(12, gap), 10, "inside the cut: where it closes");
  assert.equal(mapTime(20, gap), 16);
  const spans = [{ id: 1, start: 2, end: 6 }, { id: 2, start: 8, end: 12 }, { id: 3, start: 10.5, end: 13 }, { id: 4, start: 11, end: 18 }, { id: 5, start: 15, end: 20 }];
  const out = moveSpans(spans, gap);
  assert.deepEqual(out.map((s) => s && [s.id, s.start, s.end]), [[1, 2, 6], [2, 8, 10], null, [4, 10, 14], [5, 11, 16]]);
  assert.deepEqual(spans[0], { id: 1, start: 2, end: 6 }, "the input is untouched");
  // A trim: a clip that ended at 30 is 5 s longer / 5 s shorter.
  assert.deepEqual(trimChange(30, 5), { kind: "open", at: 30, by: 5 });
  assert.deepEqual(trimChange(30, -5), { kind: "gap", lo: 25, hi: 30 });
  assert.equal(trimChange(30, 0), undefined);
  assert.equal(trimChange(NaN, 1), undefined);
  const open = trimChange(30, 5)!;
  assert.equal(mapTime(30, open), 35, "a text that starts where the clip ended follows");
  assert.equal(mapTime(30, open, true), 30, "a text that ended there does not grow");
  assert.equal(mapTime(10, open), 10);
  assert.deepEqual(moveSpans([{ start: 25, end: 40 }], open), [{ start: 25, end: 45 }], "a text over the clip's end grows with it");
  assert.equal(mapTime(2, { kind: "gap", lo: 0, hi: 5 }), 0, "never below 0");
  for (const ch of [gap, open, trimChange(30, -5)!]) {
    for (const t of [0, 9, 10, 12, 14, 29.9, 30, 31, 100]) for (const e of [false, true]) assert.equal(P.KTimeline.mapTime!(t, ch, e), mapTime(t, ch, e));
    assert.deepEqual(P.KTimeline.moveSpans!(spans, ch), moveSpans(spans, ch));
  }
  assert.deepEqual(P.KTimeline.trimChange!(30, -5), trimChange(30, -5));
});

test("markers move along with a ripple; one inside the cut goes", () => {
  const list = [{ t: 2, label: "a" }, { t: 12, label: "in" }, { t: 20, label: "b" }];
  const gap = { kind: "gap", lo: 10, hi: 15 } as const, open = { kind: "open", at: 5, by: 3 } as const;
  assert.deepEqual(moveMarkers(list, gap), [{ t: 2, label: "a" }, { t: 15, label: "b" }]);
  assert.deepEqual(moveMarkers(list, open), [{ t: 2, label: "a" }, { t: 15, label: "in" }, { t: 23, label: "b" }]);
  for (const ch of [gap, open]) assert.deepEqual(P.KTimeline.moveMarkers!(list, ch), moveMarkers(list, ch));
});

test("the trim readout: the length now and the change", () => {
  assert.deepEqual(trimReadout(4, 3.2), { len: "3.2", delta: "−0.8" });
  assert.deepEqual(trimReadout(2, 2.5), { len: "2.5", delta: "+0.5" });
  assert.deepEqual(trimReadout(2, 2.01), { len: "2.0", delta: "0.0" });
  for (const [a, b] of [[4, 3.2], [2, 2.5]]) assert.deepEqual(P.KTimeline.trimReadout!(a, b), trimReadout(a!, b!));
});

type Moved = { clips: { from: number; to: number }[]; moved: number };

test("slipClip: the window moves inside the file, the length stays, the file's ends clamp it", () => {
  const clips = [{ id: 1, from: 10, to: 14 }, { id: 2, from: 5, to: 9, speed: 2 }];
  const r = P.KTimeline.slipClip!(clips, 0, 3, 60) as Moved;
  assert.deepEqual([r.clips[0]!.from, r.clips[0]!.to, r.moved], [13, 17, 3]);
  assert.deepEqual(clips[0], { id: 1, from: 10, to: 14 }, "the input is not changed");
  const hi = P.KTimeline.slipClip!(clips, 0, 99, 20) as Moved;
  assert.deepEqual([hi.clips[0]!.from, hi.clips[0]!.to, hi.moved], [16, 20, 6]);
  const lo = P.KTimeline.slipClip!(clips, 0, -99, 20) as Moved;
  assert.deepEqual([lo.clips[0]!.from, lo.clips[0]!.to, lo.moved], [0, 4, -10]);
  const fast = P.KTimeline.slipClip!(clips, 1, 1, 60) as Moved;
  assert.deepEqual([fast.clips[1]!.from, fast.clips[1]!.to, fast.moved], [7, 11, 1], "1 s as played is 2 s of file at double speed");
  assert.equal((P.KTimeline.slipClip!(clips, 0, 1, 14) as Moved).moved, 0, "nothing left after the clip");
  assert.equal((P.KTimeline.slipClip!(clips, 5, 1, 60) as Moved).moved, 0, "no such clip");
});

test("slideClip: the neighbours give and take, the length of the edit stays, the limits clamp it", () => {
  const slice = P.KRamp.slice;
  const clips = [{ id: 1, from: 0, to: 10 }, { id: 2, from: 20, to: 25 }, { id: 3, from: 30, to: 40 }];
  const total = (l: { from: number; to: number }[]) => l.reduce((t, c) => t + c.to - c.from, 0);
  const r = P.KTimeline.slideClip!(clips, 1, 2, [60, 60], slice) as Moved;
  assert.deepEqual([r.clips[0]!.to, r.clips[1]!.from, r.clips[1]!.to, r.clips[2]!.from, r.moved], [12, 20, 25, 32, 2]);
  assert.equal(total(r.clips), total(clips));
  const back = P.KTimeline.slideClip!(clips, 1, -3, [60, 60], slice) as Moved;
  assert.deepEqual([back.clips[0]!.to, back.clips[2]!.from, back.moved], [7, 27, -3]);
  assert.equal(total(back.clips), total(clips));
  assert.equal((P.KTimeline.slideClip!(clips, 1, 99, [60, 60], slice) as Moved).moved, 9.9, "the next clip keeps 0.1 s");
  assert.equal((P.KTimeline.slideClip!(clips, 1, 99, [12, 60], slice) as Moved).moved, 2, "the previous clip stops at its file's end");
  assert.equal((P.KTimeline.slideClip!(clips, 1, -99, [60, 60], slice) as Moved).moved, -9.9, "the previous clip keeps 0.1 s");
  assert.equal((P.KTimeline.slideClip!(clips, 1, -99, [60, 60], slice) as Moved).clips[2]!.from, 20.1);
  assert.equal((P.KTimeline.slideClip!(clips, 0, 1, [60, 60], slice) as Moved).moved, 0, "the first clip has no neighbour before it");
  assert.equal((P.KTimeline.slideClip!(clips, 2, 1, [60, 60], slice) as Moved).moved, 0, "the last clip has no neighbour after it");
});
