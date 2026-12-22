import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KFillers
import "../../../plugins/video-editor/ui/fillers.js";

type Word = { start: number; end: number; text: string };
const F = (globalThis as unknown as {
  KFillers: {
    isFiller(t: string): boolean;
    ranges(p: Array<{ words?: Word[] }>, gap?: number): Array<[number, number]>;
    flat(p: Array<{ words?: Word[] }>): Array<Word & { part: number }>;
    wordSpan(w: Word[], i: number, j: number): [number, number] | null;
  };
}).KFillers;

test("fillers in English and Hebrew, with punctuation and stretched spellings", () => {
  for (const w of ["um", "Umm,", "uh", "Uhhh", "er", "hmm", "אה", "אההה", "אמ", "אממממ.", "המ"]) assert.ok(F.isFiller(w), w);
  for (const w of ["", "hello", "אבא", "אמא", "human", "המון", "summer"]) assert.ok(!F.isFiller(w), w);
});

test("ranges: fillers only, close ones joined, words without times skipped", () => {
  const parts = [
    {
      words: [
        { start: 0, end: 0.4, text: "So" },
        { start: 0.5, end: 0.8, text: "um" },
        { start: 0.85, end: 1.1, text: "uh," },
        { start: 1.2, end: 1.6, text: "right" },
        { start: 3, end: 3.4, text: "אה" },
        { start: 5, end: 5, text: "um" },
      ],
    },
    {},
  ];
  assert.deepEqual(F.ranges(parts), [[0.5, 1.1], [3, 3.4]]);
  assert.deepEqual(F.ranges([]), []);
});

test("wordSpan covers a run of words in either order", () => {
  const w = F.flat([{ words: [{ start: 1, end: 2, text: "a" }, { start: 2, end: 3, text: "b" }, { start: 4, end: 5, text: "c" }] }]);
  assert.deepEqual(F.wordSpan(w, 2, 1), [2, 5]);
  assert.equal(F.wordSpan(w, 0, 9), null);
});
