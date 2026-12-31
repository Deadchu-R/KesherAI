import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { livePublished, savedLimits } from "./gemini-batch.js";

test("gemini batch part 2: Rust identity fixture", () => {
  const limits: unknown[] = [
    undefined, null, 3, {}, { perCopy: 4 }, { perCopy: 4.9, maxInFlight: 0, copyChars: 1 }, { perCopy: 99, maxInFlight: 1000, copyChars: 1e9 },
    { perCopy: "3", maxInFlight: null, copyChars: 2500.7 }, { perCopy: -1 },
  ];
  const now = Date.parse("2026-03-10T12:00:00.000Z");
  const at = (hoursAgo: number): string => new Date(now - hoursAgo * 3600_000).toISOString();
  const marks = { a: { done: "2026-01-01" }, b: { done: "" }, c: {} };
  const published: unknown[] = [
    undefined, {},
    { old: { at: at(10_000), ids: ["x"] }, fresh: { at: at(1), ids: ["a", "b"] }, done: { at: at(1), ids: ["a"] }, none: { at: at(1), ids: [] }, bad: { at: "no", ids: ["x"] }, newer: { at: at(0), ids: ["c"] }, same: { at: at(1), ids: ["x"] } },
    Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`p${i}`, { at: at(i / 100), ids: ["x"] }])),
  ];
  const cases = [
    ...limits.flatMap((l) => [undefined, 1, 2].map((v) => ({ kind: "limits", limits: l ?? null, version: v ?? null, result: savedLimits({ limits: l as never, limitsVersion: v }) }))),
    ...published.map((p) => ({ kind: "live", published: p ?? null, marks, now, result: livePublished(p as never, marks as never, now) })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_batch_2", cases);
  assert.deepEqual(readGolden("gemini_batch_2").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
