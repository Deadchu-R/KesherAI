import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTextAnim, textAnimFilter, textAnimSeconds, TEXT_ANIM_TRAVEL } from "./video-textanim.js";
import { cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KTextAnim
import "../../../plugins/video-editor/ui/textanim.js";

type Look = { opacity: number; dy: number };
const G = globalThis as unknown as { KTextAnim: { clean(x: unknown): Record<string, string>; seconds(t: unknown): number; at(t: unknown, now: number): Look } };

test("only a known kind and speed stay; the defaults are dropped", () => {
  assert.deepEqual(cleanTextAnim({ anim: "rise", animSpeed: "slow" }), { anim: "rise", animSpeed: "slow" });
  assert.deepEqual(cleanTextAnim({ anim: "fade", animSpeed: "normal" }), {});
  assert.deepEqual(cleanTextAnim({ anim: "spin;drawtext", animSpeed: 3 }), {});
  assert.deepEqual(cleanTextAnim(null), {});
});

test("the page's cleaner and timing match the export's", () => {
  for (const x of [{ anim: "drop" }, { anim: "none", animSpeed: "fast" }, { anim: "x" }, {}, null, { animSpeed: "slow" }]) assert.deepEqual(G.KTextAnim.clean(x), cleanTextAnim(x));
  for (const dur of [0.3, 1, 3]) for (const x of [{}, { animSpeed: "fast" }, { animSpeed: "slow" }, { anim: "none" }]) {
    assert.ok(Math.abs(G.KTextAnim.seconds({ ...x, start: 2, end: 2 + dur }) - textAnimSeconds(cleanTextAnim(x), dur)) < 1e-9);
  }
});

test("a short text gets at most a third of its time for each of in and out; none has no time", () => {
  assert.equal(textAnimSeconds({}, 3), 0.25);
  assert.equal(textAnimSeconds({ animSpeed: "slow" }, 3), 0.5);
  assert.ok(Math.abs(textAnimSeconds({ animSpeed: "slow" }, 0.6) - 0.2) < 1e-9);
  assert.equal(textAnimSeconds({ anim: "none" }, 3), 0);
  assert.equal(textAnimSeconds({}, NaN), 0);
});

test("the page's look: fade ramps, rise starts below and leaves upward, drop the other way round", () => {
  const t = { start: 1, end: 3 };
  assert.deepEqual(G.KTextAnim.at(t, 2), { opacity: 1, dy: 0 });
  assert.equal(G.KTextAnim.at(t, 1).opacity, 0);
  assert.ok(Math.abs(G.KTextAnim.at(t, 1.125).opacity - 0.5) < 1e-9);
  assert.equal(G.KTextAnim.at(t, 1.125).dy, 0);
  const rise = { ...t, anim: "rise" };
  assert.ok(Math.abs(G.KTextAnim.at(rise, 1).dy - TEXT_ANIM_TRAVEL) < 1e-9);
  assert.ok(G.KTextAnim.at(rise, 2.95).dy < 0);
  assert.ok(G.KTextAnim.at({ ...t, anim: "drop" }, 1).dy < 0);
  assert.deepEqual(G.KTextAnim.at({ ...t, anim: "none" }, 1), { opacity: 1, dy: 0 });
  assert.deepEqual(G.KTextAnim.at({ ...t, anim: "none" }, 3), { opacity: 0, dy: 0 });
});

test("the export's filter: the old fade is unchanged, none has no fades, a slide moves the overlay", () => {
  assert.deepEqual(textAnimFilter({}, 0.5, 2), { fades: ",fade=t=in:st=0.500:d=0.250:alpha=1,fade=t=out:st=1.750:d=0.250:alpha=1", y: "0" });
  assert.deepEqual(textAnimFilter({ anim: "none" }, 0.5, 2), { fades: "", y: "0" });
  const r = textAnimFilter({ anim: "rise" }, 1, 3);
  assert.match(r.y, /^if\(lt\(t,1\.000\+0\.250\),H\*0\.050\*\(1-\(t-1\.000\)\/0\.250\),if\(gt\(t,2\.750\),-H\*0\.050\*\(t-2\.750\)\/0\.250,0\)\)$/);
  assert.match(textAnimFilter({ anim: "drop", animSpeed: "fast" }, 1, 3).y, /H\*-0\.050/);
});

test("cutArgs puts the choice into the graph; a text without one keeps the old graph", () => {
  const g = (anim?: object) => { const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4 }], true, undefined, undefined, undefined, undefined, undefined, 0, [{ file: "t.png", start: 1, end: 3, ...(anim ? { anim } : {}) }]); return a[a.indexOf("-filter_complex") + 1]!; };
  assert.match(g(), /overlay=0:0:enable=/);
  assert.match(g({ anim: "none" }), /\[1:v\]format=rgba\[x0\];\[vj\]\[x0\]overlay=0:0:enable=/);
  assert.match(g({ anim: "rise" }), /overlay=0:'if\(lt\(t,/);
});
