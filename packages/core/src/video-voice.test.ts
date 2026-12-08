import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanVoice, voiceFilter } from "./video-voice.js";
import { checkSegments, cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KVoice
import "../../../plugins/video-editor/ui/voice.js";

type V = { n?: number; r?: boolean; s?: boolean; l?: boolean };
const K = (globalThis as unknown as { KVoice: { clean(x: unknown): V | undefined; set(v: V | undefined, n: string, x: unknown): V | undefined; mark(v: unknown): string } }).KVoice;

test("voice is kept to its four fields, junk and off values are dropped", () => {
  assert.deepEqual(cleanVoice({ n: 2, r: true, s: true, l: true, x: 5 }), { n: 2, r: true, s: true, l: true });
  assert.equal(cleanVoice({ s: 1 }), undefined);
  assert.equal(cleanVoice({ n: 0, r: false, l: "yes" }), undefined);
  assert.equal(cleanVoice({ n: 3 }), undefined);
  assert.equal(cleanVoice(null), undefined);
  assert.equal(cleanVoice([1]), undefined);
});

test("the page's cleaner gives the same as the export's", () => {
  for (const x of [{ n: 1 }, { n: 2, r: true }, { l: true, junk: 1 }, { n: "2" }, {}, { n: 9, r: true, l: true }, { s: true }, { s: "yes" }]) assert.deepEqual(K.clean(x), cleanVoice(x));
});

test("the filter is fixed numbers in a fixed order, empty when untouched", () => {
  assert.equal(voiceFilter(undefined), "");
  assert.equal(voiceFilter({ n: 1 }), ",afftdn=nr=12:nf=-40");
  assert.equal(voiceFilter({ s: true }), ",deesser=i=0.4");
  assert.equal(voiceFilter({ n: 2, r: true, s: true, l: true }), ",highpass=f=80,afftdn=nr=24:nf=-40,deesser=i=0.4,dynaudnorm=f=250:g=5:p=0.9");
  assert.equal(voiceFilter({ n: 2, r: true, l: true }), ",highpass=f=80,afftdn=nr=24:nf=-40,dynaudnorm=f=250:g=5:p=0.9");
});

test("setting one field at a time, and the mark", () => {
  const a = K.set(undefined, "n", 2);
  assert.deepEqual(a, { n: 2 });
  assert.deepEqual(K.set(a, "r", true), { n: 2, r: true });
  assert.equal(K.set(a, "n", 0), undefined);
  assert.deepEqual(a, { n: 2 });
  assert.equal(K.mark(a), "🎙");
  assert.equal(K.mark(undefined), "");
});

test("a stretch keeps its voice setting and the export puts it on the clip's sound", () => {
  const segs = checkSegments([{ from: 0, to: 4, voice: { n: 2, r: true, evil: "x;rm" } }, { from: 5, to: 8 }]);
  assert.deepEqual(segs[0]!.voice, { n: 2, r: true });
  assert.equal(segs[1]!.voice, undefined);
  const args = cutArgs("in.mp4", "out.mp4", segs, true).join(" ");
  assert.match(args, /\[0:a\]atrim=start=0:end=4,asetpts=PTS-STARTPTS,highpass=f=80,afftdn=nr=24:nf=-40\[a0\]/);
  assert.doesNotMatch(args, /rm/);
  assert.match(args, /atrim=start=5:end=8,asetpts=PTS-STARTPTS\[a1\]/);
});
