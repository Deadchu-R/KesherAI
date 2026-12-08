import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDuck, duckGain, duckParams } from "./video-duck.js";
import { musicGraph } from "./video-cut.js";
// @ts-expect-error plain browser scripts, they set globalThis.KDuck and KTextStyle
import "../../../plugins/video-editor/ui/duck.js";
// @ts-expect-error plain browser script (depth keys read its curves)
import "../../../plugins/video-editor/ui/keyframes.js";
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

import { cleanDuckKeys, duckRatioCommands, duckStartRatio } from "./video-duck.js";
const KD = (globalThis as unknown as { KDuck: { depthAt(k: unknown, t: number, base?: number): number; gainAt(k: unknown, t: number, base?: number): number; setKey(k: unknown, t: number, d: number): Array<{ t: number; v: number }>; cleanKeys(k: unknown): unknown[] } }).KDuck;

test("duck keys: depth follows the curve linearly, ends hold, no keys means the fixed depth", () => {
  const keys = [{ t: 2, v: 6 }, { t: 6, v: 26 }];
  assert.equal(KD.depthAt(keys, 0), 6);
  assert.equal(KD.depthAt(keys, 4), 16);
  assert.equal(KD.depthAt(keys, 99), 26);
  assert.equal(KD.depthAt([], 4, 12), 12);
  assert.ok(Math.abs(KD.gainAt(keys, 4) - duckGain(16)) < 1e-9);
  assert.deepEqual(KD.cleanKeys([{ t: 1, v: 99 }, { t: "x", v: 1 }]), [{ t: 1, v: 30 }]);
  assert.deepEqual(KD.setKey([{ t: 0, v: 5 }], 3, 20), [{ t: 0, v: 5 }, { t: 3, v: 20 }]);
  assert.deepEqual(KD.setKey([{ t: 0, v: 5 }], 0.01, 20), [{ t: 0.01, v: 20 }]);
});

test("duck keys: the page's and the export's cleaners agree", () => {
  const raw = [{ t: 3, v: 1 }, { t: 1, v: 50 }, { t: 1.01, v: 12 }, { t: -1, v: 5 }];
  assert.deepEqual(cleanDuckKeys(raw), KD.cleanKeys(raw));
});

test("duck keys: the export moves the ratio along the curve and the graph carries it", () => {
  const keys = cleanDuckKeys([{ t: 0, v: 3 }, { t: 4, v: 30 }]);
  const cmds = duckRatioCommands(keys, 6);
  assert.ok(cmds.startsWith(`0.0 sidechaincompress ratio ${duckStartRatio(keys)}; `), cmds);
  assert.ok(cmds.endsWith("ratio 20"), cmds);
  assert.equal(duckRatioCommands([], 6), "");
  assert.equal(duckRatioCommands(cleanDuckKeys([{ t: 0, v: 10 }]), 6), "");
  const m = { file: "m.mp3", start: 0, volume: 1, fadeIn: 0, fadeOut: 0, duck: true, duckKeys: keys };
  const g = musicGraph(m, 1, 6, "[va]").graph;
  assert.ok(g.includes("asendcmd=c='0.0 sidechaincompress ratio"), g);
  assert.ok(!musicGraph({ ...m, duckKeys: [] }, 1, 6, "[va]").graph.includes("asendcmd"));
});
