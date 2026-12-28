/** Golden cases for tool_small.rs (TO1.2): tool-diagnostics.ts and steps-tool.ts. Made-up data only. */
import { collectDiagnostics, parseToolVersion } from "../../../packages/core/src/tool-diagnostics.js";
import { cleanSteps, STEPS_NOTE, stepsTool } from "../../../packages/core/src/steps-tool.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

for (const s of ["git version 2.47.1.windows.1", "ffmpeg version 7.1-full_build-www.gyan.dev Copyright", "ffmpeg version n7.1\r\nbuilt", "VERSION\t3", "conversion 4", "version\r\n5", "version:6 version 7", "", "a\nversion 8", "גרסה version 9", `version ${"x".repeat(80)}`, "xversion 1 version", "version\u00a02"]) {
  add("version", s, parseToolVersion(s) ?? null);
}

add("tool", null, { note: STEPS_NOTE, tool: { risk: stepsTool().risk, spec: stepsTool().spec } });

const step = (text: unknown, status?: unknown) => ({ text, status });
const lists: unknown[] = [
  null,
  [],
  "x",
  Array.from({ length: 13 }, () => step("a")),
  [step("  one \n two  ", "completed"), step("b", "in_progress"), step("c", "odd"), step("d"), step("e", null), step("f", "done")],
  [step("a", "doing"), step("b", "in_progress")],
  [step("")],
  [null],
  [5],
  [step(5, 5)],
  [step(true), step(["a", "b"]), step({ a: 1 })],
  [step("y".repeat(200))],
  [step("now", "doing")],
];
for (const steps of lists) {
  let out: unknown;
  try {
    const clean = cleanSteps(steps);
    out = { ok: clean, said: (await stepsTool().run({ steps }, {} as never)).output };
  } catch (e) {
    out = { err: (e as Error).message };
  }
  add("steps", { steps }, out);
}

const fake = (versions: string[] | Error) => async () => {
  if (versions instanceof Error) throw versions;
  return versions;
};
const runs: (string[] | string)[][] = [
  [["5.4", " 5.4 ", "", "5.3"], [], "boom", Array.from({ length: 12 }, (_, i) => `v${i}`), ["  "]],
  [[], "e".repeat(200), ["4.3"], ["7.1"], ["2.47"]],
];
for (const r of runs) {
  const d = r.map((v) => fake(typeof v === "string" ? new Error(v) : v));
  add("collect", r, await collectDiagnostics({ unreal: d[0]!, unity: d[1]!, godot: d[2]!, ffmpeg: d[3]!, git: d[4]! }));
}

writeGolden("tool-small", cases);
