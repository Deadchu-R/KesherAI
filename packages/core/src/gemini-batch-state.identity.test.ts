import { test } from "node:test";
import assert from "node:assert/strict";

import { GeminiBatches } from "./gemini-batch.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

test("gemini batch state calls match the fixture", async () => {
  const states = [
    { marks: {} },
    { v: 1, marks: {}, limits: { maxInFlight: 500, perCopy: 4, copyChars: 100 }, mode: "link" },
    { marks: {}, limits: { maxInFlight: 3, perCopy: 4, copyChars: 9000 }, limitsVersion: 2, order: ["code:a"] },
    { limits: { perCopy: 2.9, maxInFlight: "7" }, limitsVersion: 1, marks: {} },
  ];
  const patches = [undefined, null, "x", [], {}, { maxInFlight: 0, perCopy: 99, copyChars: 2500.7 }, { perCopy: 4 }, { maxInFlight: "שלום" }];
  const cases: unknown[] = [];
  const run = async (op: "limits" | "setLimits" | "setMode", state: unknown, arg: unknown) => {
    let saved: unknown = null;
    const batches = new GeminiBatches({ load: async () => structuredClone(state), save: async (s: unknown) => { saved = s; } } as never);
    const out = op === "limits" ? await batches.limits() : await batches[op](arg);
    cases.push({ kind: op, state, arg: arg ?? null, result: { out: out ?? null, saved } });
  };
  for (const state of states) {
    await run("limits", state, null);
    for (const patch of patches) await run("setLimits", state, patch);
    for (const mode of ["connector", "link", "text", "Text", "", null, 1, "קישור"]) await run("setMode", state, mode);
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_state", cases);
  assert.deepEqual(readGolden("gemini_batch_state").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
