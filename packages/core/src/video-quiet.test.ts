import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KQuiet
import "../../../plugins/video-editor/ui/quiet.js";

type Mark = { id: number; a: number; b: number; on: boolean };
type Clip = { id: number; from: number; to: number; speed?: number; m?: number };
const Q = (globalThis as unknown as {
  KQuiet: {
    make(r: [number, number][], id: number): Mark[];
    merge(m: Mark[], r: [number, number][], id: number): Mark[];
    visible(m: Mark[], kept: (a: number, b: number) => boolean): Mark[];
    toggle(m: Mark[], id: number): Mark[];
    setAll(m: Mark[], on: boolean): Mark[];
    selected(m: Mark[], kept: (a: number, b: number) => boolean): Mark[];
    cut(c: Clip[], a: number, b: number, isAdded: (c: Clip) => boolean, id: () => number): Clip[];
    layout(m: Mark[], c: Clip[], isAdded: (c: Clip) => boolean): { id: number; on: boolean; start: number; end: number }[];
  };
}).KQuiet;

const added = (c: Clip) => !!c.m;
const keptIn = (clips: Clip[]) => (a: number, b: number) => clips.some((c) => !c.m && c.from < b - 0.05 && c.to > a + 0.05);
const ids = () => { let n = 100; return () => n++; };
const ranges = (c: Clip[]) => c.map((x) => [x.from, x.to]);

test("marks start selected, sorted, with ids counting up", () => {
  const m = Q.make([[8, 9], [2, 3]], 5);
  assert.deepEqual(m, [{ id: 5, a: 2, b: 3, on: true }, { id: 6, a: 8, b: 9, on: true }]);
});

test("select and deselect one mark or all, without changing the old list", () => {
  const m = Q.make([[2, 3], [8, 9]], 1);
  const one = Q.toggle(m, 1);
  assert.deepEqual(one.map((x) => x.on), [false, true]);
  assert.deepEqual(m.map((x) => x.on), [true, true]);
  assert.deepEqual(Q.toggle(one, 1).map((x) => x.on), [true, true]);
  assert.deepEqual(Q.setAll(m, false).map((x) => x.on), [false, false]);
  assert.deepEqual(Q.setAll(Q.setAll(m, false), true).map((x) => x.on), [true, true]);
});

test("delete selected removes only the selected stretches and the later marks shift up", () => {
  let clips: Clip[] = [{ id: 1, from: 0, to: 20 }];
  let marks = Q.make([[2, 4], [8, 9], [15, 17]], 1);
  marks = Q.toggle(marks, 2); // the middle one stays
  const before = Q.layout(marks, clips, added);
  assert.deepEqual(before.map((p) => [p.start, p.end]), [[2, 4], [8, 9], [15, 17]]);
  for (const m of Q.selected(marks, keptIn(clips))) clips = Q.cut(clips, m.a, m.b, added, ids());
  assert.deepEqual(ranges(clips), [[0, 2], [4, 15], [17, 20]]);
  // Only the deselected mark is left, and it moved up by the 2 s that were removed before it.
  const shown = Q.visible(marks, keptIn(clips));
  assert.deepEqual(shown.map((m) => m.id).sort(), [2]);
  const after = Q.layout(shown, clips, added);
  assert.deepEqual(after.map((p) => [p.start, p.end]), [[6, 7]]);
  assert.equal(after[0]!.on, false);
});

test("a delete by one mark's own button leaves every other mark selected as it was", () => {
  let clips: Clip[] = [{ id: 1, from: 0, to: 10 }];
  const marks = Q.make([[1, 2], [5, 6]], 1);
  clips = Q.cut(clips, 1, 2, added, ids());
  const shown = Q.visible(marks, keptIn(clips));
  assert.deepEqual(shown.map((m) => [m.id, m.on]), [[2, true]]);
  assert.deepEqual(Q.layout(shown, clips, added).map((p) => [p.start, p.end]), [[4, 5]]);
});

test("undo: restoring the clips brings the deleted marks back with their selection", () => {
  const start: Clip[] = [{ id: 1, from: 0, to: 20 }];
  let marks = Q.make([[2, 4], [8, 9]], 1);
  marks = Q.toggle(marks, 2);
  const snapshot = JSON.stringify(start); // what remember() keeps
  let clips = start;
  for (const m of Q.selected(marks, keptIn(clips))) clips = Q.cut(clips, m.a, m.b, added, ids());
  assert.deepEqual(Q.visible(marks, keptIn(clips)).map((m) => m.id), [2]);
  clips = JSON.parse(snapshot) as Clip[]; // undo
  const back = Q.visible(marks, keptIn(clips));
  assert.deepEqual(back.map((m) => [m.id, m.on]), [[1, true], [2, false]]);
});

test("a clip of an added file is never cut, and a cut that would leave nothing keeps the clips", () => {
  const clips: Clip[] = [{ id: 1, from: 0, to: 10 }, { id: 2, from: 0, to: 10, m: 1 }];
  const out = Q.cut(clips, 2, 4, added, ids());
  assert.deepEqual(out.filter((c) => c.m).map((c) => [c.from, c.to]), [[0, 10]]);
  const solo: Clip[] = [{ id: 1, from: 2, to: 2.05 }];
  assert.equal(Q.cut(solo, 0, 10, added, ids()), solo);
});

test("a mark across two clips is drawn in two pieces, and a faster clip draws shorter", () => {
  const clips: Clip[] = [{ id: 1, from: 0, to: 4 }, { id: 2, from: 6, to: 12, speed: 2 }];
  const marks = Q.make([[3, 8]], 1);
  const p = Q.layout(marks, clips, added);
  assert.deepEqual(p.map((x) => [x.start, x.end]), [[3, 4], [4, 5]]);
});

test("merge adds new stretches, skips overlaps, keeps the user's ticks and sorts", () => {
  const marks = Q.toggle(Q.make([[10, 12]], 1), 1); // the user unticked it
  const out = Q.merge(marks, [[5, 7], [11, 13], [20, 22], [30, 30]], 5);
  assert.deepEqual(out.map((m) => [m.id, m.a, m.b, m.on]), [[5, 5, 7, true], [1, 10, 12, false], [6, 20, 22, true]]);
  assert.deepEqual(Q.merge(out, [[5, 7]], 9), out); // marking twice changes nothing
  assert.equal(marks[0]!.on, false); // the old list is not changed
});
