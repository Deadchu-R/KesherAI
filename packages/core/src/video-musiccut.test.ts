import { test } from "node:test";
import assert from "node:assert/strict";
import { musicGraph } from "./video-cut.js";
import { cleanMusicCuts, cutMusic, musicSource } from "./video-timeline.js";
// @ts-expect-error plain browser scripts, they set globalThis.KKeyframes, KRamp and KTimeline
import "../../../plugins/video-editor/ui/timeline.js";

const K = (globalThis as unknown as { KTimeline: Record<string, (...a: unknown[]) => unknown> }).KTimeline;

test("a deleted range under the music takes that stretch of the file, also a second time", () => {
  // Music from second 2; the edit's 5..8 goes: file seconds 3..6.
  const once = cutMusic(undefined, 2, 60, 5, 8);
  assert.deepEqual(once, [[3, 6]]);
  assert.equal(musicSource(once, 2.9), 2.9);
  assert.equal(musicSource(once, 3), 6);
  // Deleting the edit's 4..6 now removes file 2..3 and 6..7: one stretch with the first cut.
  assert.deepEqual(cutMusic(once, 2, 60, 4, 6), [[2, 7]]);
  assert.deepEqual(cutMusic(once, 2, 60, 0, 1), once, "before the music: nothing cut");
  assert.deepEqual(cutMusic([], 2, 60, 0, 3), [[0, 1]], "a range over its start takes its first second");
  assert.deepEqual(cutMusic([], 0, 4, 9, 10), [], "past the file's end");
  for (const args of [[once, 2, 60, 4, 6], [[], 2, 60, 0, 3]]) assert.deepEqual(K.cutMusic!(...args), cutMusic(...(args as Parameters<typeof cutMusic>)));
  assert.equal(K.musicSource!(once, 3), 6);
  assert.equal(K.musicLength!(once, 60), 57);
});

test("the export leaves the cut stretches out before anything else; junk is dropped", () => {
  assert.deepEqual(cleanMusicCuts([[3, 6], [5, 7], ["x", 9], [8, 8], [10, 11]]), [[3, 6], [10, 11]]);
  const m = { file: "m.wav", start: 0, volume: 1, fadeIn: 0, fadeOut: 0, duck: false };
  assert.match(musicGraph({ ...m, cuts: [[3, 6]] }, 1, 10).graph, /^\[1:a\]asetnsamples=n=256:p=0,aselect='not\(between\(t,3\.000,6\.000\)\)',asetpts=N\/SR\/TB,atrim=0:10\.000/);
  assert.match(musicGraph(m, 1, 10).graph, /^\[1:a\]atrim=0:10\.000/);
});
