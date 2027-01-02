import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KSlip
import "../../../plugins/video-editor/ui/slip.js";

type Clip = { from: number; to: number; speed?: number; sourceLength?: number };
const G = globalThis as unknown as { KSlip: { FRAME: number; slip(c: Clip[], i: number, dt: number, len?: number): Clip[]; slide(c: Clip[], i: number, dt: number): Clip[] } };
const total = (cs: Clip[]) => Math.round(cs.reduce((s, c) => s + (c.to - c.from) / (c.speed ?? 1), 0) * 1000) / 1000;
const list = (): Clip[] => [
  { from: 0, to: 10, sourceLength: 20 },
  { from: 5, to: 9, sourceLength: 30 },
  { from: 2, to: 8, sourceLength: 20 },
];

test("slip in the middle keeps the length and moves in and out together", () => {
  const out = G.KSlip.slip(list(), 1, 3, 30);
  assert.deepEqual([out[1]!.from, out[1]!.to], [8, 12]);
  assert.deepEqual(out[0], list()[0]);
});

test("slip is clamped at both ends of the source", () => {
  assert.deepEqual([G.KSlip.slip(list(), 1, -99, 30)[1]!.from, G.KSlip.slip(list(), 1, -99, 30)[1]!.to], [0, 4]);
  const late = G.KSlip.slip(list(), 1, 99, 30)[1]!;
  assert.deepEqual([late.from, late.to], [26, 30]);
  const speedy = G.KSlip.slip([{ from: 0, to: 4, speed: 2 }], 0, 1, 10)[0]!;
  assert.deepEqual([speedy.from, speedy.to], [2, 6]);
});

test("slide in the middle trims both neighbours and keeps the total", () => {
  const before = total(list());
  const out = G.KSlip.slide(list(), 1, 2);
  assert.equal(out[0]!.to, 12);
  assert.equal(out[2]!.from, 4);
  assert.deepEqual([out[1]!.from, out[1]!.to], [5, 9]);
  assert.equal(total(out), before);
  const back = G.KSlip.slide(list(), 1, -1);
  assert.equal(back[0]!.to, 9);
  assert.equal(back[2]!.from, 1);
  assert.equal(total(back), before);
  const clamped = G.KSlip.slide(list(), 1, -3);
  assert.equal(clamped[2]!.from, 0);
  assert.equal(total(clamped), before);
});

test("slide is clamped so no neighbour goes under one frame", () => {
  const before = total(list());
  const late = G.KSlip.slide(list(), 1, 99);
  assert.ok(Math.abs((late[2]!.to - late[2]!.from) - G.KSlip.FRAME) < 0.002);
  assert.equal(total(late), before);
  const early = G.KSlip.slide([{ from: 0, to: 4 }, { from: 0, to: 3 }, { from: 10, to: 20 }], 1, -99);
  assert.ok(Math.abs((early[0]!.to - early[0]!.from) - G.KSlip.FRAME) < 0.002);
  assert.equal(total(early), 17);
});

test("slide at the first and last clip cannot go past the edge", () => {
  const before = total(list());
  const first = G.KSlip.slide(list(), 0, -5);
  assert.deepEqual(first, list());
  assert.deepEqual(G.KSlip.slide(list(), 0, 2), list());
  const last = G.KSlip.slide(list(), 2, 5);
  assert.deepEqual(last, list());
  assert.deepEqual(G.KSlip.slide(list(), 2, -1), list());
  assert.equal(total(first), before);
});

test("the input is not changed", () => {
  const given = list();
  const copy = JSON.parse(JSON.stringify(given));
  G.KSlip.slip(given, 1, 3, 30);
  G.KSlip.slide(given, 1, 2);
  G.KSlip.slide(given, 0, 1);
  assert.deepEqual(given, copy);
});
