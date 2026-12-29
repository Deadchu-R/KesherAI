import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanKeys, type Keyframe } from "./keyframes.js";
import { cleanDuck, cleanDuckKeys, cleanDuckTiming, DUCK_RANGE, DUCK_TIMING, duckGain, duckParams, duckRatioCommands, duckStartRatio } from "./video-duck.js";
import { cleanRamp, MAX_RAMP_PIECES, MIN_PIECE, piecesDuration, RAMP_PRESETS, RAMP_SPEED, rampPieces, rampSegments, sliceKeys, speedAt, type RampSource } from "./video-ramp.js";
import { cleanTextKeys, TEXT_KEY_RANGES, textKeysAt, textKeysExpr } from "./video-textkeys.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** The cases of crates/kesher-core/tests/video_timing.rs: what the TypeScript makes of made-up input. */

let seed = 7;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
const nums = [-100, -50.05, -50, -30, -12.34, -10, -1, 0, 0.004, 0.005, 0.009, 0.012, 0.02, 0.03, 0.04, 0.1, 0.25, 0.3, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 3.05, 4, 4.999, 5, 7.25, 10, 13.5, 20.5, 29.96, 30, 60, 200.5, 400, 1999.5, 5000, 90_000];
const eases = ["ease", "hold", "linear", "bounce", undefined, undefined, 3];
const junk = [null, undefined, true, 0, 7, "x", "שלום", [], {}, [1, 2]];

const obj = (names: string[]) => (next(8) === 0 ? pick(junk) : Object.fromEntries(names.filter(() => next(4) > 0).map((n) => [n, next(6) === 0 ? pick(junk) : pick(nums)])));
const key = (ts: readonly number[], vs: readonly number[]) => (next(12) === 0 ? pick([null, "key", { t: "1", v: 1 }, { t: 0.5 }]) : { t: pick(ts), v: pick(vs), ease: pick(eases) });
const given = (ts: readonly number[], vs: readonly number[], most: number) => Array.from({ length: next(most) }, () => key(ts, vs));
const shares = [-0.1, 0, 0.001, 0.0099, 0.01, 0.02, 0.03, 0.2, 0.35, 0.5, 0.65, 0.9, 0.99, 1, 1.2];
const speeds = [0, 0.25, 0.3, 0.5, 1, 1.005, 1.5, 2, 3, 4, 9];
const seconds = [-1, 0, 0.02, 0.5, 1, 1.02, 1.5, 2, 3.0625, 4, 5.5, 8, 12, 30, 90_000];
const curve = () => cleanKeys(given(seconds, nums, 7), -4, 4);

type Case = { fn: string; in: unknown; out: unknown };

function build(): Case[] {
  const cases: Case[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });
  add("constants", null, { DUCK_RANGE, DUCK_TIMING, RAMP_SPEED, MAX_RAMP_PIECES, MIN_PIECE, RAMP_PRESETS, TEXT_KEY_RANGES });
  for (const g of junk) {
    const x = g === undefined ? null : g;
    add("cleanDuckTiming", { given: x }, cleanDuckTiming(x));
    add("cleanDuck", { given: x }, cleanDuck(x));
    add("duckParams", { given: x }, duckParams(x));
    add("cleanRamp", { given: x }, cleanRamp(x));
    add("cleanTextKeys", { given: x, duration: 5 }, cleanTextKeys(x, 5));
  }
  for (const depth of nums) add("duckGain", { depth }, duckGain(depth));
  for (let i = 0; i < 60; i++) {
    const timing = obj(["attack", "release"]) ?? null;
    add("cleanDuckTiming", { given: timing }, cleanDuckTiming(timing));
    const duck = obj(["depth", "threshold"]) ?? null;
    add("cleanDuck", { given: duck }, cleanDuck(duck));
    add("duckParams", { given: duck }, duckParams(duck));
    const raw = given(seconds, nums, 6);
    const keys = cleanDuckKeys(raw);
    add("cleanDuckKeys", { given: raw }, keys);
    const total = pick([...seconds, 250, 500]);
    const fixed = pick([DUCK_RANGE.depth.def, 3, 25]);
    add("duckRatioCommands", { keys, total, fixed }, duckRatioCommands(keys, total, fixed));
    add("duckStartRatio", { keys, fixed }, duckStartRatio(keys, fixed));
  }
  // A curve that changes often enough to reach the most commands.
  const saw: Keyframe[] = Array.from({ length: 64 }, (_, i) => ({ t: i * 8, v: i % 2 ? 30 : 3 }));
  add("duckRatioCommands", { keys: saw, total: 600, fixed: 10 }, duckRatioCommands(saw, 600));
  for (const p of RAMP_PRESETS) {
    for (const span of [0, 0.05, 0.1, 0.15, 0.2, 0.35, 1, 2.4, 10, 123.456, -1]) {
      const pieces = rampPieces(1.5, 1.5 + span, p.keys);
      add("rampPieces", { from: 1.5, to: 1.5 + span, ramp: p.keys }, pieces);
      add("piecesDuration", { pieces }, piecesDuration(pieces));
    }
  }
  for (let i = 0; i < 100; i++) {
    const raw = given(shares, speeds, 8);
    add("cleanRamp", { given: raw }, cleanRamp(raw));
    const keys = cleanRamp(raw);
    const u = pick(shares);
    add("speedAt", { keys, u }, speedAt(keys, u));
    const from = pick(seconds), to = from + pick([0.05, 0.12, 0.2, 0.7, 1, 3.333, 9, 60, -2]);
    const pieces = rampPieces(from, to, raw);
    add("rampPieces", { from, to, ramp: raw }, pieces);
    add("piecesDuration", { pieces }, piecesDuration(pieces));
    const c = curve(), a = pick(seconds), b = a + pick([0.02, 0.5, 1, 2.5, 7]), scale = pick([0.25, 0.5, 1, 1.3333, 4]);
    add("sliceKeys", { keys: c, a, b, scale }, sliceKeys(c, a, b, scale));
  }
  for (let i = 0; i < 60; i++) {
    const from = pick([0, 1.5, 10]);
    const seg: Record<string, unknown> = { id: "clip", from, ...(next(2) ? { volume: 0.5 } : {}), to: from + pick([0.15, 1, 4, 12]), ...(next(2) ? { speed: pick([0.5, 1, 2]) } : {}), ...(next(2) ? { into: "fade" } : {}), voice: "keep" };
    for (const n of ["opacity", "scale", "x", "y", "cb", "cc", "cs", "kz", "kx", "ky"]) if (next(5) === 0) seg[n] = curve();
    const ramp = next(3) === 0 ? pick(["slowdown", "speedup", "hero", "bullet", "none"]) : given(shares, speeds, 6);
    add("rampSegments", { seg, ramp }, rampSegments(seg as unknown as RampSource, ramp));
  }
  for (let i = 0; i < 100; i++) {
    const raw = next(10) === 0 ? pick(junk) ?? null : Object.fromEntries(["o", "s", "x", "y", "z"].filter(() => next(2)).map((n) => [n, given(seconds, nums, 5)]));
    const duration = pick([0, 1, 2.5, 8, 100]);
    add("cleanTextKeys", { given: raw, duration }, cleanTextKeys(raw, duration));
    const keys = cleanTextKeys(raw, duration);
    const rel = pick(seconds), start = pick([0, 0.1, 2.5, 30.0005]);
    add("textKeysAt", { keys, rel }, textKeysAt(keys, rel));
    add("textKeysExpr", { keys, start }, textKeysExpr(keys, start));
  }
  return cases;
}

test("the video timing golden cases", () => {
  const cases = build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("video_timing", cases);
  assert.deepEqual(readGolden("video_timing").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
