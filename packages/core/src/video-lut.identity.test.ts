import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { cleanGrade, cubeText, gradeFilter, gradeValue, lutFilter, MAX_CUBE_CHARS, parseCube, wheelRgb, WHEEL_STRENGTH } from "./video-lut.js";

const fixture = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/video_lut.jsonl", import.meta.url);
const rows = "0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
const identity = "LUT_3D_SIZE 2\n" + rows;
const channels = [0, 1, 2] as const;
const levels = [0, 0.25, 0.5, 0.73, 1];
// `pow` differs in the last digit between Node builds; the Rust test compares within 1e-12.
const round12 = (value: number): number => Math.round(value * 1e12) / 1e12;

function outcome<T>(run: () => T): { ok: T } | { error: string } {
  try {
    return { ok: run() };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: error.message };
  }
}

function referenceCases() {
  const cases: { kind: string; in: unknown; out: unknown }[] = [
    { kind: "constants", in: null, out: { max: MAX_CUBE_CHARS, strength: WHEEL_STRENGTH } },
  ];
  for (const input of [
    identity,
    ("\uFEFF# comment\nTITLE \"A look\" # ignored\nLUT_IN_VIDEO_RANGE 1\n" +
      "DOMAIN_MIN -0.25 0.01 -1e-7\nDOMAIN_MAX 1.5 2 1e21\n" + identity).replaceAll("\n", "\r\n"),
    'TITLE "' + "é🙂".repeat(26) + '"\nLUT_3D_SIZE 0x2\nLUT_3D_INPUT_RANGE -1 2\n' +
      rows.replace("0 0 0", "-0 -0.00000001 0.0078125 extra").replace("1 0 0", "0b1 0o0 +2.5e-1"),
    identity.replace("0 0 0", "-0.0078125 16777217 0.123456785"),
    identity.replace("0 0 0", "1e40 -1e40 0x1000000000000081"),
    "LUT_1D_SIZE 2\n",
    "0 0 0\n",
    "LUT_3D_SIZE 2\n0 0 0\n",
    "LUT_3D_SIZE 2\n0 0 nonsense\n",
    "LUT_3D_SIZE 66\n",
    "LUT_3D_SIZE 2.5\n",
    "DOMAIN_MIN 1 0 0\n" + identity,
    "LUT_3D_INPUT_RANGE 0\n" + identity,
  ]) {
    cases.push({ kind: "cube", in: input, out: outcome(() => {
      const cube = parseCube(input);
      return { ...cube, data: [...cube.data].map(String), text: cubeText(cube) };
    }) });
  }
  for (const input of ["look-1_a.cube", "..look.cube", ".cube", "look.CUBE", "../look.cube", "a;b.cube", "a.cube\n", "é.cube"]) {
    cases.push({ kind: "lut", in: input, out: outcome(() => lutFilter(input)) });
  }
  for (const input of [
    null,
    [],
    42,
    {},
    { lift: { x: 3, y: 4 }, gamma: { x: "1", y: 0 }, gain: { x: 0, y: 0 } },
    { lift: { x: 0.123, y: -0.456 }, gamma: { x: 0, y: 0.5 }, gain: { x: 9, y: 9 } },
    { lift: { x: -0.125, y: 0.125 }, gamma: null, gain: { x: -0.005, y: 0.005 } },
    { lift: { x: 0.5, y: 0.2 }, gamma: { x: -0.4, y: 0.6 }, gain: { x: 0.1, y: -0.9 } },
    { lift: { x: 1, y: 0 }, gamma: { x: 0, y: -1 }, gain: { x: 0, y: 1 } },
    { lift: { x: Number.MAX_VALUE, y: Number.MAX_VALUE }, gamma: { x: 0.004, y: 0 }, gain: { y: 1 } },
  ]) {
    const grade = cleanGrade(input);
    const probes = channels.flatMap((channel) => levels.map((value) => [channel, value, round12(gradeValue(grade ?? {}, channel, value))]));
    const rgb = [grade?.lift, grade?.gamma, grade?.gain].map((wheel) => wheelRgb(wheel ?? { x: 0, y: 0 }));
    cases.push({ kind: "grade", in: input, out: { grade: grade ?? null, probes, rgb, filter: gradeFilter(grade) } });
  }
  return cases;
}

test("the Rust LUT fixture matches the TypeScript reference", () => {
  const expected = referenceCases().map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  if (process.env["KESHER_UPDATE_VIDEO_LUT_FIXTURE"] === "1") writeFileSync(fixture, expected);
  assert.equal(readFileSync(fixture, "utf8").replaceAll("\r\n", "\n"), expected);
});
