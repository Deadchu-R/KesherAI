import { test } from "node:test";
import assert from "node:assert/strict";
import { captionForceStyle, cleanCaptionStyle, type CaptionStyle } from "./video-capstyle.js";
import { assOf, cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KCapStyle
import "../../../plugins/video-editor/ui/capstyle.js";

const K = (globalThis as unknown as { KCapStyle: { clean(x: unknown): CaptionStyle | undefined; set(s: CaptionStyle | undefined, n: string, v: unknown): CaptionStyle | undefined; preview(s?: CaptionStyle): { color: string; fontSize: number; align: string; box: string; highlight: string } } }).KCapStyle;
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
  for (const x of [{ size: "s" }, { color: "cyan", box: true }, { pos: "middle" }, { size: "m" }, {}, { size: "x", pos: "top" }, { box: 1 }, { color: "toString" }, { karaoke: true, size: "l" }, { karaoke: "yes" }]) assert.deepEqual(K.clean(x), cleanCaptionStyle(x));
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
  assert.deepEqual(K.preview(undefined), { color: "#ffffff", fontSize: 4, align: "flex-end", box: "", highlight: "" });
  assert.deepEqual(K.preview({ pos: "top", color: "green", size: "l", box: true }), { color: "#7cfc00", fontSize: 5.6, align: "flex-start", box: "rgba(0,0,0,0.6)", highlight: "" });
});

test("the word-by-word look: a fixed field, the colours go in only with a word file, the first look is untouched", () => {
  assert.deepEqual(cleanCaptionStyle({ karaoke: true, x: 1 }), { karaoke: true });
  assert.equal(cleanCaptionStyle({ karaoke: 1 }), undefined);
  assert.deepEqual(K.set({ size: "l" }, "karaoke", true), { size: "l", karaoke: true });
  assert.equal(K.set({ karaoke: true }, "karaoke", false), undefined);
  assert.equal(captionForceStyle({ karaoke: true }), FIRST); // a plain .srt never turns whole lines yellow
  assert.equal(captionForceStyle(undefined, true), FIRST);
  assert.equal(captionForceStyle({ karaoke: true }, true), `${FIRST},PrimaryColour=&H0000E6FF,SecondaryColour=&H00FFFFFF`);
  assert.equal(captionForceStyle({ karaoke: true, color: "yellow" }, true), `${FIRST},PrimaryColour=&H00FFFFFF,SecondaryColour=&H0000E6FF`);
  assert.equal(K.preview({ karaoke: true }).highlight, "#ffe600");
  assert.equal(K.preview({ karaoke: true, color: "yellow" }).highlight, "#ffffff");
});

test("assOf: \\kf word tags from word times, nothing sent can add a tag, no word times gives nothing", () => {
  const cap = { start: 1, end: 3, text: "hello big world", words: [{ start: 1.2, end: 1.6, text: "hello" }, { start: 1.6, end: 2, text: "big" }, { start: 2, end: 2.9, text: "world" }] };
  const a = assOf([cap], { karaoke: true })!;
  assert.ok(a.includes("Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\k20}{\\kf40}hello {\\kf40}big {\\kf90}world"));
  assert.ok(a.includes("PlayResY: 288") && a.includes("Style: Default,Arial,20,&H00FFFFFF"));
  assert.equal(assOf([{ start: 0, end: 1, text: "plain" }], { karaoke: true }), undefined);
  assert.equal(assOf("nope"), undefined);
  assert.equal(assOf([{ ...cap, words: [] }]), undefined);
  // a mixed set: the plain line is drawn in the base colour (the primary one is the highlight)
  const mixed = assOf([cap, { start: 4, end: 5, text: "no words\nhere" }], { karaoke: true, color: "cyan" })!;
  assert.ok(mixed.includes("{\\1c&H00FFE500&}no words\\Nhere"));
  // injection: braces, backslashes and control characters in words and text become spaces
  const evil = assOf([{ start: 0, end: 2, text: "x", words: [{ start: 0, end: 1, text: "a{\\fs999}b\\N" }, { start: 1, end: 2, text: "ok\u0007" }] }])!;
  // eslint-disable-next-line no-control-regex -- the test sends a control character on purpose
  assert.ok(!/\{\\fs|\\N|\u0007/.test(evil.split("[Events]")[1]));
  assert.ok(evil.includes("a fs999 b"));
  // Hebrew gets right-to-left marks at both ends
  const he = assOf([{ start: 0, end: 1, text: "שלום", words: [{ start: 0, end: 1, text: "שלום" }] }])!;
  assert.ok(he.includes(",,\u200F{\\kf100}שלום\u200F"));
});

test("the export burns an .ass with the two colours, an .srt as before; the file name stays plain", () => {
  const seg = [{ from: 0, to: 2 }];
  const f = (look: object, burn: string) => cutArgs("in.mp4", "out.mp4", seg, true, undefined, burn, undefined, undefined, undefined, 0, [], look).join(" ");
  assert.ok(f({ captionStyle: { karaoke: true } }, ".kesher-burn-1.ass").includes(`subtitles=filename=.kesher-burn-1.ass:force_style='${FIRST},PrimaryColour=&H0000E6FF,SecondaryColour=&H00FFFFFF'`));
  assert.ok(f({ captionStyle: { karaoke: true } }, ".kesher-burn-1.srt").includes(`force_style='${FIRST}'`));
  assert.throws(() => f({}, "x'.ass"));
  assert.throws(() => f({}, "x.mp4"));
});
