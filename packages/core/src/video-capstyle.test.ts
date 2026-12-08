import { test } from "node:test";
import assert from "node:assert/strict";
import { captionForceStyle, cleanCaptionStyle, type CaptionStyle } from "./video-capstyle.js";
import { cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KCapStyle
import "../../../plugins/video-editor/ui/capstyle.js";

const K = (globalThis as unknown as { KCapStyle: { clean(x: unknown): CaptionStyle | undefined; set(s: CaptionStyle | undefined, n: string, v: unknown): CaptionStyle | undefined; preview(s?: CaptionStyle): { color: string; fontSize: number; align: string; box: string } } }).KCapStyle;
const FIRST = "FontName=Arial,FontSize=20,Outline=2,Shadow=0,MarginV=28";

test("a look keeps listed values only; the first look's values are dropped", () => {
  assert.deepEqual(cleanCaptionStyle({ size: "l", color: "yellow", pos: "top", box: true, x: 1 }), { size: "l", color: "yellow", pos: "top", box: true });
  assert.equal(cleanCaptionStyle({ size: "m", color: "white", pos: "bottom", box: false }), undefined);
  assert.equal(cleanCaptionStyle({ size: "huge", color: "#f00", pos: "left", box: "yes" }), undefined);
  assert.equal(cleanCaptionStyle({ size: "__proto__", color: "constructor" }), undefined);
  assert.equal(cleanCaptionStyle(null), undefined);
  assert.equal(cleanCaptionStyle([1]), undefined);
});

test("the page's cleaner gives the same as the export's", () => {
  for (const x of [{ size: "s" }, { color: "cyan", box: true }, { pos: "middle" }, { size: "m" }, {}, { size: "x", pos: "top" }, { box: 1 }, { color: "toString" }]) assert.deepEqual(K.clean(x), cleanCaptionStyle(x));
});

test("page set() adds and removes fields and never changes the old look", () => {
  const a = K.set(undefined, "color", "green");
  assert.deepEqual(a, { color: "green" });
  assert.deepEqual(K.set(a, "box", true), { color: "green", box: true });
  assert.equal(K.set(a, "color", ""), undefined);
  assert.deepEqual(a, { color: "green" });
  assert.equal(K.set(a, "pos", "nowhere")?.pos, undefined);
});

test("force_style is fixed text: the first look is unchanged, every field changes only its own part", () => {
  assert.equal(captionForceStyle(undefined), FIRST);
  assert.equal(captionForceStyle({ size: "l" }), FIRST.replace("FontSize=20", "FontSize=28"));
  assert.equal(captionForceStyle({ pos: "middle" }), `${FIRST.replace("MarginV=28", "MarginV=0")},Alignment=5`);
  assert.equal(captionForceStyle({ pos: "top" }), `${FIRST},Alignment=8`);
  assert.equal(captionForceStyle({ color: "yellow" }), `${FIRST},PrimaryColour=&H0000E6FF`);
  assert.equal(captionForceStyle({ box: true }), `${FIRST},BorderStyle=3,OutlineColour=&H99000000,BackColour=&H99000000`);
  assert.equal(captionForceStyle({ color: "evil'; drop" as never, size: "l" }), FIRST.replace("FontSize=20", "FontSize=28"));
});

test("the export uses it only with burned captions, and the first look stays byte for byte", () => {
  const seg = [{ from: 0, to: 2 }];
  const f = (look: object, burn?: string) => cutArgs("in.mp4", "out.mp4", seg, true, undefined, burn, undefined, undefined, undefined, 0, [], look).join(" ");
  assert.ok(f({}, "c.srt").includes(`force_style='${FIRST}'`));
  assert.ok(f({ captionStyle: { size: "s", color: "cyan" } }, "c.srt").includes("FontSize=16,Outline=2,Shadow=0,MarginV=28,PrimaryColour=&H00FFE500'"));
  assert.ok(!f({ captionStyle: { size: "s" } }).includes("force_style"));
});

test("the preview follows the look", () => {
  assert.deepEqual(K.preview(undefined), { color: "#ffffff", fontSize: 4, align: "flex-end", box: "" });
  assert.deepEqual(K.preview({ pos: "top", color: "green", size: "l", box: true }), { color: "#7cfc00", fontSize: 5.6, align: "flex-start", box: "rgba(0,0,0,0.6)" });
});
