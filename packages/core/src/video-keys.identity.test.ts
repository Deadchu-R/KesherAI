import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cleanKeys, keyExpr, keyValueAt, type Keyframe } from "./keyframes.js";
import { cleanColour, colourFilter, type ColourKeys } from "./video-color.js";

/**
 * The cases of the Rust port (apps/kesherd/crates/kesher-core/src/video_keys.rs): this test makes them from the
 * TypeScript and checks that the fixture the Rust test reads is what they give. `KESHER_WRITE_FIXTURES=1` rewrites it.
 */
const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/video_keys.jsonl", import.meta.url);

let seed = 11;
const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(xs: readonly T[]): T => xs[next(xs.length)]!;
const number = (): number => pick([0, 0.5, 1, 2.5, 0.03125, 0.00005, 0.12345, 1.0005, 0.04, 0.039, 86_400, 86_401, -1, -0.00001, 7.00049, 33.33333, next(1000) / 7, next(100_000) / 1000, -next(100) / 3]);
const rawKey = (): unknown =>
  pick([
    () => ({ t: number(), v: number(), ease: pick(["ease", "hold", "linear", undefined, 3]) }),
    () => ({ t: number(), v: number() }),
    () => ({ t: "1", v: 0.5 }),
    () => ({ t: 1 }),
    () => null,
    () => 5,
    () => ({ t: next(30) / 4, v: next(20) / 10 - 0.5, ease: pick(["ease", "hold", undefined]) }),
  ])();

const lines: unknown[] = [];

for (const bad of [null, 1, "x", {}, [], [null], { t: 1, v: 1 }]) lines.push({ fn: "clean_keys", in: bad, min: 0, max: 1, out: cleanKeys(bad) });
for (let i = 0; i < 80; i++) {
  const given = Array.from({ length: next(i % 10 === 0 ? 300 : 9) }, rawKey);
  const [min, max] = pick([[0, 1], [-0.5, 0.5], [0.5, 1.5], [0, 2]]) as [number, number];
  lines.push({ fn: "clean_keys", in: given, min, max, out: cleanKeys(given, min, max) });
}

const curves: Keyframe[][] = [[]];
for (let i = 0; i < 60; i++) curves.push(cleanKeys(Array.from({ length: 1 + next(7) }, () => ({ t: next(40) / 4, v: next(21) / 10 - 0.5, ease: pick(["ease", "hold", undefined]) })), -0.5, 1.5));
curves.push([{ t: 0.03125, v: 0.03125 }, { t: 0.1, v: 0.00001 }], [{ t: 1, v: -0.00001 }, { t: 2, v: 0, ease: "hold" }], [{ t: 0, v: 1.00005, ease: "ease" }, { t: 100, v: 1 }]);
for (const keys of curves) {
  for (const tv of ["T", "t"] as const) lines.push({ fn: "key_expr", keys, fallback: pick([1, 0, 0.03125]), tv, out: "" });
  for (let i = 0; i < 8; i++) lines.push({ fn: "key_value_at", keys, t: pick([0, 1, 2.5, next(400) / 40, -1, 1000]), fallback: pick([1, 0]), out: 0 });
}
for (const l of lines as Array<Record<string, unknown>>) {
  if (l.fn === "key_expr") l.out = keyExpr(l.keys as Keyframe[], l.fallback as number, l.tv as "T" | "t");
  if (l.fn === "key_value_at") l.out = keyValueAt(l.keys as Keyframe[], l.t as number, l.fallback as number);
}

const colourInputs: unknown[] = [null, undefined, 1, "x", [], {}, { b: 0, c: 1, s: 1 }, { b: "0.2" }, { b: 0.005 }, { b: 0.125, c: 1.005, s: 0.015 }, { b: 9, c: -9, s: 9 }, { c: 1.2345 }];
for (let i = 0; i < 40; i++) colourInputs.push({ b: pick([undefined, number(), 0.1, 0]), c: pick([undefined, number(), 1.1]), s: pick([undefined, number(), 0.5, 1]) });
for (const given of colourInputs) lines.push({ fn: "clean_colour", in: given ?? null, out: cleanColour(given) ?? null });

const colours = colourInputs.map((c) => cleanColour(c)).filter((c) => c !== undefined);
for (let i = 0; i < 60; i++) {
  const colour = pick([undefined, ...colours]);
  const keys: ColourKeys | undefined = pick([undefined, {}, { b: [] }, { b: pick(curves) }, { c: pick(curves), s: pick(curves) }, { b: pick(curves), c: pick(curves), s: pick(curves) }]);
  lines.push({ fn: "colour_filter", colour: colour ?? null, keys: keys ?? null, out: colourFilter(colour, keys) });
}

const text = lines.map((l) => JSON.stringify(l)).join("\n") + "\n";

test("the fixture of the Rust video_keys port is what keyframes.ts and video-color.ts give", () => {
  if (process.env.KESHER_WRITE_FIXTURES === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text);
  assert.ok(lines.length > 400);
});
