import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cleanKeys, keyExpr, keyValueAt, type Keyframe } from "./keyframes.js";
import { cleanColour, colourFilter, type Colour, type ColourKeys } from "./video-color.js";

/**
 * The golden cases of apps/kesherd/crates/kesher-core/tests/video_keys.rs: what the TypeScript makes of made-up input.
 * The file is checked here; It is written when it is missing, or again with `KESHER_WRITE_FIXTURES=1`.
 */
const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/video_keys.jsonl", import.meta.url);

let seed = 11;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
const times = [0, 0.01, 0.5, 1, 1.0005, 1.02, 1.03125, 2, 2.5, 3.0625, 4, 7.25, 10, 60, 86_400, 86_400.5, -1, -0.0004, Infinity, NaN];
const values = [0, 0.0005, 0.25, 0.5, 0.75, 1, 1.5, 2, -0.3, -2.5, 5, 0.03125, 0.1234567, Infinity];
const eases = ["ease", "hold", "linear", "bounce", undefined, undefined, 3];

function dirtyKey(): unknown {
  const r = next(12);
  if (r === 0) return null;
  if (r === 1) return { t: "1", v: 1 };
  if (r === 2) return { t: pick(times) };
  if (r === 3) return "key";
  return { t: pick(times), v: pick(values), ease: pick(eases) };
}

function cleanCurve(): Keyframe[] {
  const given = Array.from({ length: next(7) }, () => ({ t: pick(times), v: pick(values), ease: pick(eases) }));
  return cleanKeys(given, -1, 3);
}

const cases: Array<{ fn: string; in: unknown; out: unknown }> = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

for (const given of [[], "no", null, 5, {}, [{ t: 2, v: 5 }, { t: -1, v: 1 }, { t: 1, v: "1" }, null, { t: 0.5, v: -3, ease: "bounce" }, { t: 1.99, v: 0.4, ease: "hold" }, { t: Infinity, v: 1 }]]) {
  add("cleanKeys", { given }, cleanKeys(given));
}
for (let i = 0; i < 120; i++) {
  const given = Array.from({ length: next(9) }, dirtyKey);
  const [min, max] = pick([[0, 1], [-1, 3], [0, 100], [0.5, 0.5]] as const);
  add("cleanKeys", { given, min, max }, cleanKeys(given, min, max));
}
// More than 256 keys, and more than 64 that survive.
const many = Array.from({ length: 300 }, (_, i) => ({ t: i * 0.1, v: (i % 10) / 10 }));
add("cleanKeys", { given: many }, cleanKeys(many));

for (let i = 0; i < 150; i++) {
  const keys = cleanCurve();
  const fallback = pick([0, 1, 0.7, -0.25]);
  const t = pick([-1, 0, 0.5, 1, 1.5, 2, 3.3, 4, 6, 100]);
  add("keyValueAt", { keys, t, fallback }, keyValueAt(keys, t, fallback));
}
for (let i = 0; i < 150; i++) {
  const keys = cleanCurve();
  const fallback = pick([0, 1, 0.7, -0.25, 0.03125, 1e-7]);
  const tv = pick(["T", "t"] as const);
  add("keyExpr", { keys, fallback, tv }, keyExpr(keys, fallback, tv));
}

const colourGiven = [null, 5, "x", [], {}, { b: 0, c: 1, s: 1 }, { b: 0.7, c: 0.1, s: 3 }, { b: -0.004, c: 1.004, s: 1.006 }, { b: 0.125, c: 1.005, s: 0.015 }, { b: "0.2", c: null, s: 0.5 }, { b: -0.5, c: 1.5, s: 0 }, { s: 2 }, { c: 1.25 }];
for (const given of colourGiven) add("cleanColour", { given }, cleanColour(given) ?? null);
for (let i = 0; i < 60; i++) {
  const given = { b: pick([0, 0.2, -0.7, 0.005, -0.125, 9, "a"]), c: pick([1, 0.6, 1.234, 0.004, -3, null]), s: pick([1, 0, 0.995, 1.5, 2.5, Infinity]) };
  add("cleanColour", { given }, cleanColour(given) ?? null);
}

const colours: Array<Colour | undefined> = [undefined, {}, { b: 0.2 }, { c: 1.25, s: 0.5 }, { b: -0.125, c: 0.995, s: 1.5 }];
for (const colour of colours) {
  add("colourFilter", { colour }, colourFilter(colour));
  for (let i = 0; i < 12; i++) {
    const keys: ColourKeys = {};
    for (const n of ["b", "c", "s"] as const) if (next(2)) keys[n] = next(5) ? cleanCurve() : [];
    add("colourFilter", { colour, keys }, colourFilter(colour, keys));
  }
}

test("the golden cases of the Rust port are what the TypeScript makes", () => {
  const text = cases.map((c) => JSON.stringify(c)).join("\n") + "\n";
  if (process.env.KESHER_WRITE_FIXTURES === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8").replace(/\r\n/g, "\n"), text);
  assert.ok(cases.length > 500);
});
