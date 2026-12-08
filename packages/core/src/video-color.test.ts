import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanColour, colourFilter } from "./video-color.js";
import { checkSegments } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KColor
import "../../../plugins/video-editor/ui/color.js";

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
