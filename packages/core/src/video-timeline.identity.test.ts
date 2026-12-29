import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanKeys } from "./keyframes.js";
import {
  addMarker, cleanMarkers, cleanMusicCuts, cutMusic, edgeTimes, editLength, keepAround, mapTime, markerNear, MAX_LABEL, MAX_MARKERS, MIN_SOURCE, moveMarkers, moveSpans, musicSource,
  renameMarker, rippleDelete, rollEdge, snap, stepMarker, trimChange, trimEdge, trimReadout, type TimeChange,
} from "./video-timeline.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** The cases of crates/kesher-core/tests/video_timeline.rs: what the TypeScript makes of made-up timelines. */

let seed = 13;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
const times = [-2, -0.5, 0, 0.0004, 0.05, 0.09, 0.1, 0.15, 0.5, 1, 1.05, 1.25, 1.5, 2, 2.25, 3, 3.75, 4, 5, 6.5, 8, 10, 12, 20, 60, 86_400, 86_401];
const some = [0, 0.05, 0.5, 1, 2, 2.5, 3, 4, 6, 9];
const labels = ["", " intro  ", "שלום\nעולם", "a=b;c#d\\e", "x".repeat(50), "  ", "Chapter\u00a0one\t two", 7, null, undefined];
const junk = [null, true, 0, "x", {}, [], "[1]"];

const marks = () => Array.from({ length: next(6) }, () => (next(10) === 0 ? pick(junk) : { t: next(10) === 0 ? "1" : pick(times), label: pick(labels) }));
const clip = (id: number) => {
  const from = pick(some);
  const c: Record<string, unknown> = { ...(next(4) ? { id } : {}), from, to: from + pick([0.1, 0.3, 1, 2.5, 4, 8]), ...(next(3) === 0 ? { speed: pick([0.25, 0.5, 2, 4, 1.5]) } : {}), ...(next(3) === 0 ? { into: "fade" } : {}), voice: "keep" };
  for (const n of ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"]) if (next(6) === 0) c[n] = cleanKeys([0, 1, 2].map(() => ({ t: pick(some), v: pick(some), ease: pick(["ease", "hold", undefined]) })), -10, 10);
  return c as { from: number; to: number; id?: number };
};
const clips = () => Array.from({ length: next(5) }, (_, i) => clip(i + 1));
const change = (): TimeChange => (next(2) ? { kind: "gap", lo: pick(times), hi: pick(times) } : { kind: "open", at: pick(times), by: pick([-3, -0.5, 0.5, 2]) });
const cutsGiven = () => Array.from({ length: next(6) }, () => (next(6) === 0 ? pick(junk) : [pick([...times, "2", "", " 3 ", "0x10", "1e1", "abc", null, true, [], [4], ["5"]]), pick([...times, "7", "Infinity", null, false, [9], [1, 2], {}])]));

type Case = { fn: string; in: unknown; out: unknown };

function build(): Case[] {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out === undefined ? null : out });
  add("constants", null, { MAX_MARKERS, MAX_LABEL, MIN_SOURCE });
  for (const g of junk) {
    add("cleanMarkers", { given: g }, cleanMarkers(g));
    add("cleanMusicCuts", { given: g }, cleanMusicCuts(g));
    add("cleanMusicCuts", { given: [g, g] }, cleanMusicCuts([g, g]));
  }
  const many = Array.from({ length: 420 }, (_, i) => ({ t: i * 0.5, label: `m${i}` }));
  add("cleanMarkers", { given: many }, cleanMarkers(many));
  for (let i = 0; i < 60; i++) {
    const given = marks();
    add("cleanMarkers", { given }, cleanMarkers(given));
    const markers = cleanMarkers(marks());
    const t = next(2) && markers.length ? pick(markers).t + pick([0, 0.05, 0.02, -0.01, 0.2]) : pick(times);
    const label = String(pick(labels) ?? "");
    add("addMarker", { markers, t, label }, addMarker(markers, t, label));
    add("markerNear", { markers, t }, markerNear(markers, t));
    add("renameMarker", { markers, t, label }, renameMarker(markers, t, label));
    add("stepMarker", { markers, t, dir: 1 }, stepMarker(markers, t, 1));
    add("stepMarker", { markers, t, dir: -1 }, stepMarker(markers, t, -1));
    const points = Array.from({ length: next(5) }, () => pick(times));
    const within = pick([0, 0.1, 0.5, 2]);
    add("snap", { t, points, within }, snap(t, points, within));
    const ch = change();
    add("moveMarkers", { markers, change: ch }, moveMarkers(markers, ch));
    add("mapTime", { t, change: ch }, mapTime(t, ch));
    add("mapTime", { t, change: ch, isEnd: true }, mapTime(t, ch, true));
    const spans = Array.from({ length: next(4) }, () => { const start = pick(some); return { id: "s", start, end: start + pick([0.02, 0.05, 1, 4]), text: "טקסט" }; });
    const minLen = pick([0.05, 0.5]);
    add("moveSpans", { spans, change: ch, minLen }, moveSpans(spans, ch, minLen));
    const clipEnd = pick(times), delta = pick([-2, -0.0001, 0, 0.0005, 0.7]);
    add("trimChange", { clipEnd, delta }, trimChange(clipEnd, delta));
    const was = pick(times), now = pick([...times, 0.25, 0.75, -0.25, 1.15, 2.45]);
    add("trimReadout", { was, now }, trimReadout(was, now));
    const seconds = pick([0, 0.05, 3, 10, 20]);
    const ranges = Array.from({ length: next(5) }, () => ({ start: pick(times), end: pick(times) }));
    add("keepAround", { seconds, ranges }, keepAround(seconds, ranges));
    const raw = cutsGiven();
    add("cleanMusicCuts", { given: raw }, cleanMusicCuts(raw));
    const cuts = cleanMusicCuts(Array.from({ length: next(4) }, (_, k) => [k * 3 + pick([0, 0.5]), k * 3 + pick([1, 2, 3])]));
    const rel = pick(times);
    add("musicSource", { cuts, rel }, musicSource(cuts, rel));
    const args = { cuts, start: pick(some), duration: pick([2, 10, 60]), lo: pick(times), hi: pick(times) };
    add("cutMusic", args, cutMusic(args.cuts, args.start, args.duration, args.lo, args.hi));
  }
  for (let i = 0; i < 90; i++) {
    const list = clips();
    add("editLength", { clips: list }, editLength(list));
    add("edgeTimes", { clips: list }, edgeTimes(list));
    const a = pick(times), b = next(2) ? a + pick([0.001, 0.05, 0.5, 1, 3, 9]) : pick(times);
    add("rippleDelete", { clips: list, a, b }, rippleDelete(list, a, b));
    let id = 100;
    add("rippleDelete", { clips: list, a, b, newId: true }, rippleDelete(list, a, b, () => id++));
    const at = next(list.length + 1), edge = pick(["start", "end"] as const), dt = pick([-20, -1, -0.3, -0.0001, 0, 0.2, 1, 7]), sourceLen = pick([4, 12, 30]);
    add("trimEdge", { clips: list, i: at, edge, dt, sourceLen }, trimEdge(list, at, edge, dt, sourceLen));
    const lens = [pick([4, 12, 30]), pick([4, 12, 30])] as const;
    add("rollEdge", { clips: list, i: at, dt, lens }, rollEdge(list, at, dt, lens));
  }
  return cases;
}

test("the video timeline golden cases", () => {
  const cases = build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("video_timeline", cases);
  assert.deepEqual(readGolden("video_timeline").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
