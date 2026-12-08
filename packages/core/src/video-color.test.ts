import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanColour, colourFilter } from "./video-color.js";
import { checkSegments } from "./video-cut.js";
import { keyValueAt } from "./keyframes.js";
// @ts-expect-error plain browser script, it sets globalThis.KColor
import "../../../plugins/video-editor/ui/color.js";
// @ts-expect-error plain browser script (colour keys read its curves)
import "../../../plugins/video-editor/ui/keyframes.js";

type Col = { b?: number; c?: number; s?: number };
const K = (globalThis as unknown as { KColor: { clean(x: unknown): Col | undefined; css(x: unknown): string; set(c: Col | undefined, n: string, v: number): Col | undefined } }).KColor;

test("colour is kept in range, junk and neutral values are dropped", () => {
  assert.deepEqual(cleanColour({ b: 9, c: 0, s: 1, x: 5 }), { b: 0.5, c: 0.5 });
  assert.equal(cleanColour({ b: 0, c: 1, s: 1 }), undefined);
  assert.equal(cleanColour({ b: "1", c: NaN, s: Infinity }), undefined);
  assert.equal(cleanColour(null), undefined);
  assert.equal(cleanColour([1, 2]), undefined);
});

test("the page's cleaner gives the same as the export's", () => {
  for (const x of [{ b: 0.123, c: 1.4, s: 2.5 }, { s: -1 }, {}, { b: 0.5, c: 1.5, s: 0 }]) assert.deepEqual(K.clean(x), cleanColour(x));
});

test("the filter is numbers only, and empty when untouched", () => {
  assert.equal(colourFilter(undefined), "");
  assert.equal(colourFilter({ b: 0.1, s: 0 }), ",eq=brightness=0.10:contrast=1.00:saturation=0.00");
});

test("the player's CSS filter, and setting one value at a time", () => {
  assert.equal(K.css(undefined), "");
  assert.equal(K.css({ b: 0.2, c: 1.2, s: 0 }), "brightness(1.2) contrast(1.2) saturate(0)");
  const a = K.set(undefined, "s", 0.5);
  assert.deepEqual(a, { s: 0.5 });
  assert.deepEqual(K.set(a, "b", 0.1), { s: 0.5, b: 0.1 });
  assert.equal(K.set(a, "s", 1), undefined);
  assert.deepEqual(a, { s: 0.5 });
});

test("a stretch keeps a cleaned colour in the export plan, and drops a neutral one", () => {
  const [s] = checkSegments([{ from: 0, to: 2, color: { b: 5, c: 1 } }]);
  assert.deepEqual(s!.color, { b: 0.5 });
  assert.equal("color" in checkSegments([{ from: 0, to: 2, color: { c: 1 } }])[0]!, false);
});

type Clip = { color?: Col; cb?: Key[]; cc?: Key[]; cs?: Key[] };
type Key = { t: number; v: number; ease?: string };
const KC = (globalThis as unknown as { KColor: { at(c: Clip, t: number): Col | undefined; animated(c: Clip): boolean; keyAll(c: Clip, t: number): Clip; unkey(c: Clip, t: number): Clip } }).KColor;
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 0.011, `${a} is not ${b}`);

test("colour keys: a setting with keys follows its curve linearly, the others keep the fixed value", () => {
  const clip: Clip = { color: { c: 1.2 }, cb: [{ t: 0, v: 0 }, { t: 4, v: 0.4 }] };
  near(KC.at(clip, 0)?.b ?? 0, 0);
  near(KC.at(clip, 2)?.b, 0.2);
  near(KC.at(clip, 9)?.b, 0.4);
  near(KC.at(clip, 2)?.c, 1.2);
  assert.equal(KC.at({}, 3), undefined);
  assert.equal(KC.animated(clip), true);
  assert.equal(KC.animated({ color: { b: 0.1 } }), false);
});

test("colour keys: key all and un-key keep what the picture shows", () => {
  const keyed = KC.keyAll({ color: { s: 0.5 } }, 2);
  assert.equal(keyed.cs?.length, 2);
  near(KC.at(keyed, 1)?.s, 0.5);
  const plain = KC.unkey({ color: { b: 0.1 }, cb: [{ t: 0, v: 0 }, { t: 2, v: 0.3 }] }, 1);
  assert.equal(plain.cb, undefined);
  near(plain.color?.b, 0.15);
});

test("colour keys: segments keep them, drop neutral ones, and the filter follows the curve by time", () => {
  const [s] = checkSegments([{ from: 0, to: 4, cb: [{ t: 0, v: 0 }, { t: 2, v: 9 }], cc: [{ t: 0, v: 1 }], cs: "x" }]);
  assert.deepEqual(s!.cb, [{ t: 0, v: 0 }, { t: 2, v: 0.5 }]);
  assert.equal(s!.cc, undefined);
  assert.equal(s!.cs, undefined);
  const f = colourFilter({ c: 1.2 }, { b: s!.cb });
  assert.ok(f.startsWith(",eq=brightness='if(lt(t,0),0,"), f);
  assert.ok(f.includes(":contrast=1.20:saturation=1.00:eval=frame"), f);
  assert.ok(/^[,a-z0-9=.:'()+\-*/ ]*$/.test(f), "numbers and FFmpeg functions only");
  assert.equal(colourFilter(undefined, {}), "");
});

test("colour keys: the page and the export read a curve the same way", () => {
  const keys: Key[] = [{ t: 0, v: 0.5 }, { t: 3, v: 1.5 }];
  near(KC.at({ cc: keys }, 0.75)?.c, keyValueAt(keys, 0.75));
});
