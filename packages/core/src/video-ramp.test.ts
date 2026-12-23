import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanRamp, MAX_RAMP_PIECES, piecesDuration, RAMP_PRESETS, rampPieces, rampSegments, sliceKeys, speedAt } from "./video-ramp.js";
import { checkSegments } from "./video-cut.js";
// @ts-expect-error plain browser scripts, they set globalThis.KKeyframes and KRamp
import "../../../plugins/video-editor/ui/keyframes.js";
// @ts-expect-error plain browser script
import "../../../plugins/video-editor/ui/ramp.js";

const G = globalThis as unknown as { KRamp: { clean(x: unknown): unknown[]; pieces(a: number, b: number, k: unknown): unknown[]; PRESETS: Array<{ id: string; keys: unknown[] }>; slice(k: unknown, a: number, b: number, s: number): unknown[] } };

test("junk and flat curves are not ramps", () => {
  assert.deepEqual(cleanRamp(null), []);
  assert.deepEqual(cleanRamp([{ t: 0, v: 1 }]), []);
  assert.deepEqual(cleanRamp([{ t: 0, v: 2 }, { t: 1, v: 2 }]), []);
  assert.deepEqual(cleanRamp([{ t: 0, v: 99 }, { t: 2, v: 1 }, { t: 1, v: -3 }, { t: "x", v: 1 }]), [{ t: 0, v: 4 }, { t: 1, v: 0.25 }]);
});

test("pieces join exactly, stay within the limits and follow the curve", () => {
  for (const p of RAMP_PRESETS) {
    const pieces = rampPieces(2, 12, p.keys);
    assert.ok(pieces.length > 1 && pieces.length <= MAX_RAMP_PIECES, p.id);
    assert.equal(pieces[0]!.from, 2);
    assert.equal(pieces.at(-1)!.to, 12);
    pieces.forEach((x, i) => {
      assert.ok(x.to - x.from >= 0.0999, `${p.id} piece ${i} too short`);
      assert.ok(x.speed >= 0.25 && x.speed <= 4);
      if (i) assert.equal(x.from, pieces[i - 1]!.to);
    });
  }
  const slow = rampPieces(0, 10, RAMP_PRESETS[0]!.keys);
  assert.ok(slow[0]!.speed > slow.at(-1)!.speed, "slows down toward the end");
  const hero = rampPieces(0, 10, RAMP_PRESETS[2]!.keys);
  const min = hero.reduce((a, b) => (b.speed < a.speed ? b : a));
  assert.ok(min.from > 3 && min.to < 7, "the slow part sits in the middle");
});

test("a ramp changes the length as the curve says", () => {
  const d = piecesDuration(rampPieces(0, 10, RAMP_PRESETS[0]!.keys));
  assert.ok(d > 10 && d < 40, String(d));
  const f = piecesDuration(rampPieces(0, 10, RAMP_PRESETS[1]!.keys));
  assert.ok(f < 10, String(f));
});

test("a short stretch becomes one piece at the average speed; junk is one normal piece", () => {
  const one = rampPieces(0, 0.15, RAMP_PRESETS[0]!.keys);
  assert.equal(one.length, 1);
  assert.deepEqual(rampPieces(0, 5, "x"), [{ from: 0, to: 5, speed: 1 }]);
  assert.deepEqual(rampPieces(5, 5, RAMP_PRESETS[0]!.keys), []);
  assert.equal(speedAt(RAMP_PRESETS[0]!.keys, 5), 0.25);
});

test("keyframe curves are cut to each piece and keep their look at the cut", () => {
  const keys = [{ t: 0, v: 0 }, { t: 10, v: 1 }];
  const s = sliceKeys(keys, 2, 6, 2);
  assert.deepEqual(s, [{ t: 0, v: 0.2 }, { t: 8, v: 0.6 }]);
  assert.deepEqual(sliceKeys(undefined, 0, 1), []);
});

test("rampSegments: fields carried, the way in only on the first piece, results pass the export's check", () => {
  const seg = { from: 0, to: 6, volume: 0.5, into: { kind: "fade", seconds: 0.5 }, opacity: [{ t: 0, v: 0 }, { t: 6, v: 1 }] };
  const out = rampSegments(seg, "hero");
  assert.ok(out.length > 1);
  assert.ok(out.every((s) => s.volume === 0.5));
  assert.ok(out[0]!.into && out.slice(1).every((s) => !s.into));
  assert.equal(rampSegments(seg, "nope").length, 1);
  assert.equal(checkSegments(out).length, out.length);
  // the opacity ends where it started and finishes at 1
  assert.equal(out.at(-1)!.opacity!.at(-1)!.v, 1);
  assert.equal(out[0]!.opacity![0]!.v, 0);
});

test("the page's maths match the export's", () => {
  assert.deepEqual(G.KRamp.PRESETS.map((p) => p.id), RAMP_PRESETS.map((p) => p.id));
  for (const p of RAMP_PRESETS) {
    assert.deepEqual(G.KRamp.clean(p.keys), cleanRamp(p.keys));
    assert.deepEqual(G.KRamp.pieces(1.5, 9.25, p.keys), rampPieces(1.5, 9.25, p.keys));
  }
  assert.deepEqual(G.KRamp.clean([{ t: 0, v: 9 }, { t: 1, v: 0 }]), cleanRamp([{ t: 0, v: 9 }, { t: 1, v: 0 }]));
  assert.deepEqual(G.KRamp.slice([{ t: 0, v: 0 }, { t: 10, v: 1 }], 2, 6, 2), sliceKeys([{ t: 0, v: 0 }, { t: 10, v: 1 }], 2, 6, 2));
});

test("a curve drawn by hand: points are added, dragged between their neighbours and removed", () => {
  type Key = { t: number; v: number };
  const R = (globalThis as unknown as { KRamp: {
    FLAT(): Key[]; clean(k: Key[]): Key[]; speedOfY(y: number): number; addKey(k: Key[], x: number, y: number): { keys: Key[]; i: number };
    hit(k: Key[], x: number, y: number, rx: number, ry: number): number; moveKey(k: Key[], i: number, x: number, y: number): Key[]; removeKey(k: Key[], i: number): Key[];
  } }).KRamp;
  let keys = R.FLAT();
  assert.equal(R.clean(keys).length, 0, "a straight line is not a ramp");
  assert.equal(R.speedOfY(0), 4);
  assert.equal(R.speedOfY(1), 0.25);
  assert.equal(R.speedOfY(0.51), 1, "snaps to normal speed");
  const added = R.addKey(keys, 0.5, 0.75);
  assert.equal(added.i, 1);
  assert.equal(added.keys[1]!.v, 0.5);
  keys = added.keys;
  assert.equal(R.hit(keys, 0.51, 0.74, 0.05, 0.05), 1);
  assert.equal(R.hit(keys, 0.3, 0.3, 0.05, 0.05), -1);
  assert.equal(R.addKey(keys, 0.505, 0).i, -1);
  assert.equal(R.moveKey(keys, 1, 2, 0)[1]!.t, 0.98, "stops before the next point");
  assert.equal(R.moveKey(keys, 0, 0.4, 0)[0]!.t, 0, "an end only goes up and down");
  assert.equal(R.removeKey(keys, 0).length, 3);
  assert.equal(R.removeKey(keys, 1).length, 2);
  assert.ok(rampPieces(0, 10, keys).length > 1, "the export side takes the drawn keys");
});
