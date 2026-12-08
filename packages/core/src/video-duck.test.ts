import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDuck, duckGain, duckParams } from "./video-duck.js";
import { musicGraph } from "./video-cut.js";
// @ts-expect-error plain browser scripts, they set globalThis.KDuck and KTextStyle
import "../../../plugins/video-editor/ui/duck.js";
// @ts-expect-error plain browser script
import "../../../plugins/video-editor/ui/textstyle.js";

type Duck = { depth: number; threshold: number };
const G = globalThis as unknown as { KDuck: { clean(x: unknown): Duck; gain(d: number): number }; KTextStyle: { clean(x: unknown): Record<string, string>; metrics(h: number, t: unknown): { size: number; fill: string; strokeWidth: number; stroke: string } } };

test("ducking numbers are kept in range, junk gets the default", () => {
  assert.deepEqual(cleanDuck({ depth: 99, threshold: -99 }), { depth: 30, threshold: -50 });
  assert.deepEqual(cleanDuck({ depth: "x", threshold: NaN }), { depth: 10, threshold: -30 });
  assert.deepEqual(cleanDuck(null), { depth: 10, threshold: -30 });
});

test("the page's cleaner and gain match the export's", () => {
  for (const x of [{ depth: 12.34, threshold: -20 }, { depth: 0 }, {}, null, { threshold: 5 }]) assert.deepEqual(G.KDuck.clean(x), cleanDuck(x));
  for (const d of [3, 10, 30]) assert.equal(G.KDuck.gain(d), duckGain(d));
  assert.ok(Math.abs(duckGain(10) - 0.316) < 0.001);
});

test("depth and threshold become the side-chain's ratio and level; the defaults are the old look", () => {
  assert.deepEqual(duckParams({}), { threshold: 10 ** (-30 / 20), ratio: 8 });
  assert.equal(duckParams({ depth: 30 }).ratio, 20);
  assert.equal(duckParams({ depth: 3 }).ratio, 3);
  assert.ok(duckParams({ threshold: -10 }).threshold > duckParams({ threshold: -50 }).threshold);
  const m = { file: "s.mp3", start: 0, volume: 1, fadeIn: 0, fadeOut: 0, duck: true };
  assert.match(musicGraph({ ...m, duckDepth: 20, duckThreshold: -40 }, 1, 10, "[a]").graph, /sidechaincompress=threshold=0\.01000:ratio=15:/);
  assert.match(musicGraph({ ...m, duckDepth: NaN }, 1, 10, "[a]").graph, /ratio=8:/);
});

test("title styles: safe values only, the old looks unchanged, black gets a white outline", () => {
  const K = G.KTextStyle;
  assert.deepEqual(K.clean({ size: "huge", color: "red;drawtext", outline: "x" }), {});
  assert.deepEqual(K.clean({ size: "xl", color: "#FFD400", outline: "thick" }), { size: "xl", color: "#ffd400", outline: "thick" });
  const plain = K.metrics(1080, { style: "plain" });
  assert.deepEqual({ ...plain, strokeWidth: 0 }, { size: 64, fill: "#ffffff", strokeWidth: 0, stroke: "rgba(0,0,0,0.85)" });
  assert.ok(Math.abs(plain.strokeWidth - 64 / 7) < 1e-9);
  assert.equal(K.metrics(1080, { style: "box" }).strokeWidth, 0);
  assert.equal(K.metrics(1080, { style: "big" }).size, 135);
  assert.ok(Math.abs(K.metrics(1080, { style: "box", size: "l", outline: "thick" }).strokeWidth - 108 / 3.5) < 1e-9);
  assert.equal(K.metrics(1080, { style: "plain", color: "#000000" }).stroke, "rgba(255,255,255,0.9)");
});
