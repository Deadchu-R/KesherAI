import { test } from "node:test";
import assert from "node:assert/strict";
import { checkMediaEdit, mediaEditToFfmpeg, type SoundOp } from "@kesher/shared";
import { estimateSoundBytes, laneLength, musicLane, musicSettings, newText, opText, putLane, putText, removeText, soundApply, soundEdit, soundLayout, soundLength, soundLocate } from "./media-sound";
import { wholeFile } from "./media-timeline";

test("the layout follows trim, cut and speed back to the source; fade, gain, mute and normalize leave it alone", () => {
  assert.deepEqual(soundLayout([], 10), [{ at: 0, len: 10, from: 0, speed: 1 }]);
  const same = soundLayout([{ op: "fade", a: 0, b: 1, dir: "in" }, { op: "gain", a: 1, b: 2, db: 3 }, { op: "mute", a: 2, b: 3 }, { op: "normalize" }], 10);
  assert.equal(soundLength(same), 10);
  const cut = soundLayout([{ op: "cut", a: 2, b: 4 }], 10);
  assert.deepEqual(cut, [{ at: 0, len: 2, from: 0, speed: 1 }, { at: 2, len: 6, from: 4, speed: 1 }]);
  assert.deepEqual(soundLocate(cut, 3), { index: 1, time: 5 });
  // A trim after a cut reads the result's times, not the source's.
  const both = soundLayout([{ op: "cut", a: 2, b: 4 }, { op: "trim", a: 1, b: 5 }], 10);
  assert.equal(soundLength(both), 4);
  assert.deepEqual(both.map((p) => [p.at, p.len, p.from]), [[0, 1, 1], [1, 3, 4]]);
});

test("speed shortens its stretch and the rest follows; a whole-lane speed changes everything", () => {
  const p = soundLayout([{ op: "speed", a: 2, b: 6, speed: 2 }], 10);
  assert.equal(soundLength(p), 8);
  assert.deepEqual(p.map((x) => [x.at, x.len, x.from, x.speed]), [[0, 2, 0, 1], [2, 2, 2, 2], [4, 4, 6, 1]]);
  assert.deepEqual(soundLocate(p, 3), { index: 1, time: 4 });
  assert.equal(soundLength(soundLayout([{ op: "speed", speed: 0.5 }], 10)), 20);
  assert.equal(soundLength(soundLayout([{ op: "silence", at: 4, duration: 1.5 }], 10)), 11.5);
  assert.equal(soundLocate([], 1), undefined);
});

test("a tool and a selection become ops; tools that need a range say so, a cut of everything is refused", () => {
  const sel = { start: 1, end: 3 };
  const op = (tool: Parameters<typeof soundApply>[1], value = 0, s: typeof sel | null = sel): SoundOp[] => {
    const r = soundApply([], tool, s ?? undefined, value, 10);
    assert.ok("ops" in r, JSON.stringify(r));
    return r.ops;
  };
  assert.deepEqual(op("trim"), [{ op: "trim", a: 1, b: 3 }]);
  assert.deepEqual(op("cut"), [{ op: "cut", a: 1, b: 3 }]);
  assert.deepEqual(op("mute"), [{ op: "mute", a: 1, b: 3 }]);
  assert.deepEqual(op("gain", -6), [{ op: "gain", a: 1, b: 3, db: -6 }]);
  assert.equal(op("fade").length, 2);
  assert.deepEqual(op("normalize", 0, null), [{ op: "normalize" }]);
  assert.deepEqual(op("speed", 1.5, null), [{ op: "speed", speed: 1.5 }]);
  assert.deepEqual(op("speed", 1.5), [{ op: "speed", a: 1, b: 3, speed: 1.5 }]);
  for (const t of ["trim", "cut", "fade", "gain", "mute"] as const) assert.deepEqual(soundApply([], t, undefined, 0, 10), { error: "range" });
  assert.deepEqual(soundApply([], "cut", { start: 0, end: 10 }, 0, 10), { error: "empty" });
  // Ops are added after the earlier ones, which stay.
  const r = soundApply([{ op: "trim", a: 0, b: 5 }], "mute", sel, 0, 5);
  assert.ok("ops" in r && r.ops.length === 2);
});

test("a sound-mode list is a valid edit the PC can render, whatever the tools made", () => {
  let ops: SoundOp[] = [];
  const add = (tool: Parameters<typeof soundApply>[1], sel?: { start: number; end: number }, v = 0): void => {
    const r = soundApply(ops, tool, sel, v, soundLength(soundLayout(ops, 20)));
    assert.ok("ops" in r);
    ops = r.ops;
  };
  add("trim", { start: 2, end: 18 });
  add("cut", { start: 3, end: 5 });
  add("fade", { start: 0, end: 4 });
  add("gain", { start: 1, end: 2 }, 6);
  add("mute", { start: 2, end: 3 });
  add("normalize");
  add("speed", { start: 0, end: 4 }, 0.75);
  const e = checkMediaEdit(soundEdit(ops), 1);
  assert.equal(e.video.length, 0);
  const g = mediaEditToFfmpeg(e, [{ file: "s.wav" }]);
  assert.equal(g.audio, "[l0_o]");
  assert.match(g.filter, /loudnorm/);
  assert.match(g.filter, /atempo=0.75/);
  assert.ok(estimateSoundBytes(10) === 200000);
  assert.match(opText(ops[0]!, false), /^Trim 2\.0-18\.0$/);
  assert.match(opText({ op: "normalize" }, true), /הכול/);
});

test("a text starts at the playhead, empty text is dropped, and texts are put, replaced and removed", () => {
  const e0 = wholeFile(10);
  const t = newText(4, 10);
  assert.deepEqual(t, { text: "", from: 4, to: 7, pos: "bottom", size: "medium" });
  assert.deepEqual(newText(9.9, 10), { text: "", from: 9.5, to: 10, pos: "bottom", size: "medium" });
  assert.equal(putText(e0, -1, t).texts, undefined);
  const e1 = putText(e0, -1, { ...t, text: "  שלום  " });
  assert.equal(e1.texts![0]!.text, "שלום");
  const e2 = putText(e1, 0, { ...t, text: "Hi", size: "large" });
  assert.equal(e2.texts!.length, 1);
  assert.equal(e2.texts![0]!.size, "large");
  assert.equal(putText(e2, 0, t).texts, undefined);
  assert.equal(removeText(e2, 0).texts, undefined);
  assert.equal(putText(e2, -1, { ...t, text: "Two" }).texts!.length, 2);
  assert.equal(e0.texts, undefined);
  checkMediaEdit(e2, 1);
});

test("a music lane is cut to the picture, faded, set to its volume, and read back for the sheet", () => {
  const s = { start: 2, volume: 0.5, fadeIn: 1, fadeOut: 3 };
  // A song longer than what is left under the picture is trimmed to it.
  const l = musicLane(1, 60, 10, s);
  assert.deepEqual(l, { src: 1, start: 2, volume: 0.5, ops: [{ op: "trim", a: 0, b: 8 }, { op: "fade", a: 0, b: 1, dir: "in" }, { op: "fade", a: 5, b: 8, dir: "out" }] });
  assert.equal(laneLength(l, 60), 8);
  assert.deepEqual(musicSettings(l), s);
  // A short song is not trimmed, fades are at most half of it, and a volume of 100% is left out.
  const short = musicLane(1, 3, 10, { start: 0, volume: 1, fadeIn: 5, fadeOut: 0 });
  assert.deepEqual(short, { src: 1, start: 0, ops: [{ op: "fade", a: 0, b: 1.5, dir: "in" }] });
  assert.deepEqual(musicLane(1, 5, 10, { start: 99, volume: 9, fadeIn: 0, fadeOut: 0 }), { src: 1, start: 9.5, volume: 1.5, ops: [{ op: "trim", a: 0, b: 0.5 }] });
  const e = putLane(wholeFile(10), -1, l);
  assert.equal(e.lanes.length, 1);
  assert.equal(putLane(e, 0, { ...l, start: 0 }).lanes[0]!.start, 0);
  assert.equal(putLane(e, 0, undefined).lanes.length, 0);
  const g = mediaEditToFfmpeg(checkMediaEdit(e, 2), [{ file: "v.mp4" }, { file: "song.mp3" }]);
  assert.match(g.filter, /amix=inputs=2/);
  assert.equal(e.lanes.length, 1);
});
