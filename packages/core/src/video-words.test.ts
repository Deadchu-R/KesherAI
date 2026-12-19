import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KQuiet
import "../../../plugins/video-editor/ui/quiet.js";
// @ts-expect-error plain browser script, it sets globalThis.KWords
import "../../../plugins/video-editor/ui/words.js";

type Word = { start: number; end: number; text: string };
type Part = { start: number; end: number; text: string; words?: Word[] };
type Timed = Word & { line: number; i: number };
type Clip = { id: number; from: number; to: number; m?: number };
const g = globalThis as unknown as {
  KWords: {
    isFiller(text: string): boolean;
    allWords(parts: Part[]): Timed[];
    key(w: Timed): string;
    ranges(words: Word[], gap?: number): [number, number][];
    chosenRanges(parts: Part[], chosen: Set<string>): [number, number][];
    fillerRanges(parts: Part[]): [number, number][];
  };
  KQuiet: {
    merge(m: { id: number; a: number; b: number; on: boolean }[], r: [number, number][], id: number): { id: number; a: number; b: number; on: boolean }[];
    cut(c: Clip[], a: number, b: number, isAdded: (c: Clip) => boolean, id: () => number): Clip[];
  };
};
const W = g.KWords;

const parts: Part[] = [
  { start: 0, end: 3, text: "Um, hello world", words: [{ start: 0.2, end: 0.5, text: "Um," }, { start: 0.6, end: 1, text: "hello" }, { start: 1.05, end: 1.5, text: "world" }] },
  { start: 4, end: 6, text: "אממ שלום אם", words: [{ start: 4, end: 4.4, text: "אממ" }, { start: 4.5, end: 5, text: "שלום" }, { start: 5.1, end: 5.4, text: "אם" }] },
  { start: 7, end: 8, text: "no word times" },
];

test("filler sounds in English and Hebrew are found; real words are not", () => {
  for (const f of ["um", "Um,", "[uh]", "umm", "uhm", "er", "erm", "ah", "hmm", "mm", "אממ", "אמ", "אה", "אהה", "אהם", "מממ"]) assert.equal(W.isFiller(f), true, f);
  for (const w of ["hello", "a", "I", "am", "her", "אם", "אמא", "אהבה", "מה", "", "m"]) assert.equal(W.isFiller(w), false, w);
});

test("allWords: every timed word with its line and place, lines without word times give none", () => {
  const all = W.allWords([...parts, { start: 9, end: 10, text: "bad", words: [{ start: 9, end: 9, text: "zero" }] }]);
  assert.equal(all.length, 6);
  assert.deepEqual(all.map(W.key), ["0:0", "0:1", "0:2", "1:0", "1:1", "1:2"]);
});

test("words close together become one stretch to cut", () => {
  assert.deepEqual(W.ranges([{ start: 1.05, end: 1.5, text: "b" }, { start: 0.6, end: 1, text: "a" }, { start: 3, end: 3.2, text: "c" }]), [[0.6, 1.5], [3, 3.2]]);
  assert.deepEqual(W.chosenRanges(parts, new Set(["0:1", "0:2", "1:1"])), [[0.6, 1.5], [4.5, 5]]);
  assert.deepEqual(W.chosenRanges(parts, new Set()), []);
});

test("filler stretches: one per filler sound, the Hebrew \"אם\" is kept", () => {
  assert.deepEqual(W.fillerRanges(parts), [[0.2, 0.5], [4, 4.4]]);
});

test("cutting chosen words out of the edit leaves the rest of the clip in place", () => {
  let n = 10;
  let clips: Clip[] = [{ id: 1, from: 0, to: 8 }];
  for (const [a, b] of W.chosenRanges(parts, new Set(["0:1", "0:2"]))) clips = g.KQuiet.cut(clips, a, b, (c) => !!c.m, () => n++);
  assert.deepEqual(clips.map((c) => [c.from, c.to]), [[0, 0.6], [1.5, 8]]);
});

test("filler words become marks next to the quiet ones, without doubling an existing mark", () => {
  const marks = g.KQuiet.merge([{ id: 1, a: 0.2, b: 0.5, on: false }], W.fillerRanges(parts), 2);
  assert.deepEqual(marks.map((m) => [m.a, m.b, m.on]), [[0.2, 0.5, false], [4, 4.4, true]]);
});
