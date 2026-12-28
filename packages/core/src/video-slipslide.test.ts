import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KTimeline
import "../../../plugins/video-editor/ui/timeline.js";

const T = (globalThis as unknown as { KTimeline: Record<string, (...a: unknown[]) => unknown> }).KTimeline;
const slice = (keys: unknown, a: number, b: number) => keys;
const played = (c: { from: number; to: number; speed?: number }) => (c.to - c.from) / (c.speed ?? 1);
const total = (clips: Array<{ from: number; to: number; speed?: number }>) => clips.reduce((t, c) => t + played(c), 0);

test("slip moves the source window, keeps place and length, clamps at the source ends", () => {
  const clips = [
    { id: 1, from: 0, to: 10 },
    { id: 2, from: 5, to: 15 },
    { id: 3, from: 0, to: 4 },
  ];
  const r = T.slipClip!(clips, 1, 2, 60, slice) as { clips: typeof clips; moved: number };
  assert.equal(r.moved, 2);
  assert.deepEqual(r.clips[1], { id: 2, from: 7, to: 17 });
  assert.deepEqual(r.clips[0], clips[0]);
  assert.deepEqual(r.clips[2], clips[2]);
  assert.equal(played(r.clips[1]!), played(clips[1]!));
  assert.equal(total(r.clips), total(clips));
  const hi = T.slipClip!(clips, 1, 99, 60, slice) as { clips: typeof clips; moved: number };
  assert.deepEqual(hi.clips[1], { id: 2, from: 50, to: 60 });
  assert.equal(hi.moved, 45);
  const lo = T.slipClip!(clips, 1, -99, 60, slice) as { clips: typeof clips; moved: number };
  assert.deepEqual(lo.clips[1], { id: 2, from: 0, to: 10 });
  assert.equal(lo.moved, -5);
  const sp = T.slipClip!([{ id: 1, from: 2, to: 12, speed: 2 }], 0, 1, 60, slice) as { clips: Array<{ from: number; to: number; speed?: number }>; moved: number };
  assert.deepEqual(sp.clips[0], { id: 1, from: 4, to: 14, speed: 2 });
  assert.equal(sp.moved, 1);
});

test("slide moves the clip, the neighbours' edges follow, total length stays, clamps at the neighbours' media", () => {
  const clips = [
    { id: 1, from: 0, to: 10 },
    { id: 2, from: 5, to: 15 },
    { id: 3, from: 0, to: 4 },
  ];
  const r = T.slideClip!(clips, 1, 2, [60, 60, 60], slice) as { clips: typeof clips; moved: number };
  assert.equal(r.moved, 2);
  assert.deepEqual(r.clips[0], { id: 1, from: 0, to: 12 });
  assert.deepEqual(r.clips[1], { id: 2, from: 5, to: 15 });
  assert.deepEqual(r.clips[2], { id: 3, from: 2, to: 4 });
  assert.equal(total(r.clips), total(clips));
  const hi = T.slideClip!(clips, 1, 99, [60, 60, 60], slice) as { clips: typeof clips; moved: number };
  assert.equal(hi.moved, 3.9);
  assert.deepEqual(hi.clips[2], { id: 3, from: 3.9, to: 4 });
  assert.equal(hi.clips[0]!.to, 13.9);
  assert.equal(hi.clips[1]!.from, 5);
  assert.equal(hi.clips[1]!.to, 15);
  const lo = T.slideClip!(clips, 1, -99, [60, 60, 60], slice) as { clips: typeof clips; moved: number };
  assert.equal(lo.moved, 0); // the next clip already starts at 0, so there is nowhere to slide left
  assert.deepEqual(lo.clips, clips);
  const first = T.slideClip!(clips, 0, 2, [60, 60, 60], slice) as { clips: typeof clips; moved: number };
  assert.equal(first.moved, 2);
  assert.deepEqual(first.clips[0], { id: 1, from: 0, to: 10 });
  assert.deepEqual(first.clips[1], { id: 2, from: 7, to: 15 });
  assert.deepEqual(first.clips[2], clips[2]);
  const last = T.slideClip!(clips, 2, -2, [60, 60, 60], slice) as { clips: typeof clips; moved: number };
  assert.equal(last.moved, -2);
  assert.deepEqual(last.clips[1], { id: 2, from: 5, to: 13 });
  assert.deepEqual(last.clips[2], { id: 3, from: 0, to: 4 });
  assert.deepEqual(last.clips[0], clips[0]);
});

test("slide with speed keeps the clip window and moves the neighbours", () => {
  const clips = [{ id: 1, from: 0, to: 10, speed: 2 }, { id: 2, from: 5, to: 15 }];
  const r = T.slideClip!(clips, 1, 1, [60, 60], slice) as { clips: typeof clips; moved: number };
  assert.equal(r.moved, 1);
  assert.deepEqual(r.clips[0], { id: 1, from: 0, to: 12, speed: 2 });
  assert.deepEqual(r.clips[1], { id: 2, from: 5, to: 15 });
});
